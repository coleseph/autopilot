/**
 * The Auto runner's attempt API (T-409 sections 6 and 7, docs/design/T-409.md).
 *
 * - The token is `Authorization: Attempt <token>`; its user id opens that user's RLS scope and the
 *   hash must match (packages/db auto-attempts). Every failure is the same 401.
 * - `bundle`: single use. Claims the attempt, then re-reads everything a run needs under the
 *   user's RLS and re-runs `autoPreflight`; anything that fails stops the attempt before the
 *   runner holds a value. KMS and file reads are I/O, so they happen outside transactions (T-102).
 * - `submitIntent`: the click gate. In one transaction it locks the application, reads the global
 *   kill switch (a throw counts as on), re-runs the lane policy and the preflight with today's
 *   cap, flag and challenge history, and only then marks the attempt `submit_intent` and applies
 *   `start_submit` through the state machine. A refusal changes nothing.
 * - `result`: settles the attempt with a closed-shape result. The workflow applies the outcome.
 */
import {
  autoPreflight,
  FillPlanSchema,
  FormSchemaSchema,
  isFixtureHost,
  laneFormFacts,
  toFillPlan,
  type AtsMatch,
  type FormSchema,
} from '@autopilot/ats-core';
import { AppError, type AutoBundle } from '@autopilot/contracts';
import {
  classifyLane,
  InvalidTransitionError,
  submitStageLaneInput,
  type JobLaneContext,
} from '@autopilot/core';
import {
  applyTransition,
  beginSubmitIntent,
  claimBundle,
  loadLaneContext,
  loadSubmitFacts,
  parseAttemptToken,
  peekAttempt,
  settleWithToken,
  type ParsedAttemptToken,
  type Tx,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import { planWithContext } from '../fill/plan';
import type { AutoAttemptOptions, AutoAttemptService, IntentDecision } from './types';

const db = (tx: object): Tx => tx as Tx;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SCHEME = 'Attempt ';
/** The settings the Auto preflight reads. Both default off and nothing here turns them on yet. */
const AUTO_SETTINGS = { useDraftedAnswers: false, schemaConfirmed: false } as const;

function unauthorized(): AppError {
  return new AppError('unauthenticated', 'Authentication required');
}

function tokenOf(authorization: string | undefined): ParsedAttemptToken {
  if (authorization === undefined || !authorization.startsWith(SCHEME)) throw unauthorized();
  const parsed = parseAttemptToken(authorization.slice(SCHEME.length));
  if (parsed === null) throw unauthorized();
  return parsed;
}

interface Loaded {
  readonly ats: 'greenhouse' | 'lever' | 'ashby';
  readonly state: string;
  readonly lane: string | null;
  readonly applyUrl: string;
  readonly match: AtsMatch;
  readonly schema: FormSchema;
}

async function loadApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
  opts: AutoAttemptOptions,
): Promise<Loaded> {
  const res = await tx.execute<{
    state: string;
    lane: string | null;
    url: string | null;
    schema: unknown;
  }>(sql`
    SELECT a.state, a.lane, j.canonical_url AS url, fs.schema
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id
     WHERE a.id = ${applicationId} AND a.user_id = ${userId}`);
  const row = res.rows[0];
  if (row === undefined || row.url === null) throw new AppError('not_found', 'Not found');
  let url: URL;
  try {
    url = new URL(row.url);
  } catch {
    throw new AppError('conflict', 'Application cannot run', [{ path: 'url', code: 'invalid' }]);
  }
  if (isFixtureHost(url) && opts.allowFixtureHosts !== true) {
    throw new AppError('conflict', 'Application cannot run', [{ path: 'url', code: 'fixture' }]);
  }
  for (const adapter of opts.adapters) {
    const match = adapter.detect(url);
    if (match === null) continue;
    const schema = FormSchemaSchema.safeParse(row.schema);
    // Auto never plans from a form it has not seen (section 4): no stored schema, no run.
    if (!schema.success || schema.data.ats !== match.ats) {
      throw new AppError('conflict', 'Form not available', [{ path: 'schema', code: 'missing' }]);
    }
    return {
      ats: adapter.ats,
      state: row.state,
      lane: row.lane,
      applyUrl: url.href,
      match,
      schema: schema.data,
    };
  }
  throw new AppError('conflict', 'Application cannot run', [{ path: 'ats', code: 'unsupported' }]);
}

async function killed(opts: AutoAttemptOptions, tx: object): Promise<boolean> {
  try {
    return await opts.autoKilled(tx);
  } catch {
    return true; // unreadable means on: fail closed
  }
}

export function createAutoAttemptService(opts: AutoAttemptOptions): AutoAttemptService {
  const now = opts.now ?? (() => new Date());

  async function bundle(authorization: string | undefined, traceId: string): Promise<AutoBundle> {
    const token = tokenOf(authorization);
    const claimed = await opts.db.withUserTx(token.userId, (tx) => claimBundle(db(tx), token));
    if (claimed === null) throw unauthorized();
    const { userId, applicationId, attemptId, targetHost } = claimed;

    if (!(await opts.autoAvailable(userId))) {
      throw new AppError('conflict', 'Auto is not available', [{ path: 'auto', code: 'off' }]);
    }
    const key = await opts.keys.get(userId);
    const built = await opts.db.withUserTx(userId, async (t) => {
      const tx = db(t);
      if (await killed(opts, tx)) {
        throw new AppError('conflict', 'Auto is not available', [{ path: 'auto', code: 'kill' }]);
      }
      const app = await loadApplication(tx, userId, applicationId, opts);
      if (app.state !== 'auto_ready' || app.lane !== 'auto') {
        throw new AppError('conflict', 'Application is not ready', [
          { path: 'state', code: app.state },
        ]);
      }
      if (new URL(app.applyUrl).host.toLowerCase() !== targetHost.toLowerCase()) {
        throw new AppError('conflict', 'Target changed', [{ path: 'url', code: 'host' }]);
      }
      const { plan, ctx } = await planWithContext(tx, userId, applicationId, app.schema, key);
      const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
      if (!pre.ok) {
        throw new AppError(
          'conflict',
          'Auto preflight failed',
          pre.reasons.map((code) => ({ path: 'preflight', code })),
        );
      }
      return { app, plan: pre.plan };
    });

    const files: AutoBundle['files'] = [];
    for (const op of built.plan.ops) {
      if (op.kind !== 'attach') continue;
      const file = await opts.readFile(userId, op.file.fileId);
      if (file === null || file.bytes.byteLength > MAX_FILE_BYTES) {
        throw new AppError('conflict', 'A file is not available', [
          { path: 'file', code: 'missing' },
        ]);
      }
      files.push({
        ref: op.signature,
        name: file.name,
        mimeType: file.mimeType,
        contentBase64: Buffer.from(file.bytes).toString('base64'),
      });
    }
    return {
      attemptId,
      applicationId,
      ats: built.app.ats,
      applyUrl: built.app.applyUrl,
      targetHost,
      traceId,
      plan: toFillPlan(FillPlanSchema.parse(built.plan)) as unknown as Record<string, unknown>,
      files,
    };
  }

  async function submitIntent(
    authorization: string | undefined,
    _traceId: string,
  ): Promise<IntentDecision> {
    const token = tokenOf(authorization);
    // KMS is I/O: fetch the key before the transaction (the plan decrypt needs it).
    const key = await opts.keys.get(token.userId);
    return opts.db.withUserTx(token.userId, async (t) => {
      const tx = db(t);
      const attempt = await peekAttempt(tx, token, 'bundle_served');
      if (attempt === null) throw unauthorized();
      const { userId, applicationId } = attempt;

      const facts = await loadSubmitFacts(tx, userId, applicationId); // locks the application
      if (facts === null || facts.state !== 'auto_ready') return refusal('not_ready');
      if (await killed(opts, tx)) return refusal('kill_switch');
      const available = await opts.autoAvailable(userId);

      const app = await loadApplication(tx, userId, applicationId, opts);
      const { plan, ctx } = await planWithContext(tx, userId, applicationId, app.schema, key);
      const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
      if (!pre.ok || facts.profileId === null || facts.jobId === null)
        return refusal('lane_not_auto');

      const lane = await loadLaneContext(tx, userId, facts.profileId, [facts.jobId], {
        now: now(),
        autoAvailable: available,
        readyAdapters: new Set(opts.adapters.map((a) => a.ats)),
      });
      const job: JobLaneContext = lane?.jobs.get(facts.jobId) ?? {
        ats: null,
        adapterReady: false,
        daysSinceChallenge: null,
      };
      const decision = classifyLane(
        lane === null
          ? null
          : submitStageLaneInput(lane.profile, job, {
              form: laneFormFacts(app.schema, ctx, plan),
              riskyIntents: facts.riskyIntents,
              knockoutUnknowns: facts.knockoutUnknowns,
              fitScore: facts.fitScore,
            }),
      );
      if (decision.lane !== 'auto') return refusal('lane_not_auto');

      if ((await beginSubmitIntent(tx, token)) === null) throw unauthorized();
      try {
        await applyTransition(tx, {
          applicationId,
          event: 'start_submit',
          actor: 'worker:auto_runner',
          reason: 'lane_policy',
          trace: { traceId: null },
        });
      } catch (err) {
        // The row is locked and `auto_ready` was checked above, so this is a race with a user
        // action on another connection: refuse, and let the transaction roll back the intent.
        if (err instanceof InvalidTransitionError) throw new AppError('conflict', 'Not ready');
        throw err;
      }
      return { allowed: true as const, policyVersion: decision.policyVersion };
    });
  }

  async function result(
    authorization: string | undefined,
    body: Parameters<AutoAttemptService['result']>[1],
  ): Promise<void> {
    const token = tokenOf(authorization);
    const settled = await opts.db.withUserTx(token.userId, (tx) =>
      settleWithToken(db(tx), token, body),
    );
    if (settled === null) throw unauthorized();
  }

  return { bundle, submitIntent, result };
}

function refusal(reason: 'kill_switch' | 'lane_not_auto' | 'not_ready'): IntentDecision {
  return { allowed: false, reason };
}
