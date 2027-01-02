/**
 * What a run needs to fill the form (T-409 section 6): the plan, the target and the files, read
 * again under the person's RLS after the attempt was claimed. Used by the cloud runner and, since
 * T-957, by the person's own browser. KMS and file reads are I/O, so they happen outside
 * transactions (T-102). Anything that fails throws `Refused` before a value leaves.
 */
import { autoPreflight, FillPlanSchema, toFillPlan, type FillOp } from '@autopilot/ats-core';
import type { AutoBundle } from '@autopilot/contracts';
import type { Tx } from '@autopilot/db';
import { planWithContext } from '@autopilot/sending';
import { AUTO_SETTINGS, killed, loadApplication, Refused, sendRoute } from './gate';
import type { AutoAttemptOptions } from './types';

const db = (tx: object): Tx => tx as Tx;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The files the plan attaches. Read outside a transaction (T-102). */
async function readFiles(
  opts: AutoAttemptOptions,
  userId: string,
  ops: readonly FillOp[],
): Promise<AutoBundle['files']> {
  const files: AutoBundle['files'] = [];
  for (const op of ops) {
    if (op.kind !== 'attach') continue;
    const file = await opts.readFile(userId, op.file.fileId);
    if (file === null || file.bytes.byteLength > MAX_FILE_BYTES) {
      throw new Refused(['file_unavailable'], 'A file is not available');
    }
    files.push({
      ref: op.signature,
      name: file.name,
      mimeType: file.mimeType,
      contentBase64: Buffer.from(file.bytes).toString('base64'),
    });
  }
  return files;
}

export async function buildBundle(
  opts: AutoAttemptOptions,
  claimed: { userId: string; applicationId: string; attemptId: string; targetHost: string },
  traceId: string,
): Promise<AutoBundle> {
  const { userId, applicationId, attemptId, targetHost } = claimed;

  const key = await opts.keys.get(userId);
  const built = await opts.db.withUserTx(userId, async (t) => {
    const tx = db(t);
    if (await killed(opts, tx)) {
      throw new Refused(['kill_switch'], 'Auto is not available');
    }
    const app = await loadApplication(tx, userId, applicationId, opts);
    const route = await sendRoute(opts, tx, app, userId);
    if (!route.allowed) {
      throw new Refused(['auto_off'], 'Auto is not available');
    }
    // T-956: a deferred send stays put until its day comes; an attempt queued earlier gets nothing.
    if (app.state !== 'auto_ready' || app.lane !== 'auto' || app.waiting) {
      throw new Refused(['not_ready'], 'Application is not ready');
    }
    if (new URL(app.applyUrl).host.toLowerCase() !== targetHost.toLowerCase()) {
      throw new Refused(['host_changed'], 'Target changed');
    }
    const { plan, ctx, fallbacks } = await planWithContext(
      tx,
      userId,
      applicationId,
      app.schema,
      key,
    );
    const pre = autoPreflight(app.schema, ctx, plan, AUTO_SETTINGS);
    if (!pre.ok) {
      throw new Refused(pre.reasons, 'Auto preflight failed');
    }
    // T-1022: the early answer. It lets the run fill past an invisible check and nothing more.
    // Only an exact `true` opens, whatever a store might hand back (hence `unknown`).
    return {
      app,
      plan: pre.plan,
      fallbacks,
      passiveChecks: (route.passiveChecks as unknown) === true,
    };
  });

  const files = await readFiles(opts, userId, built.plan.ops);
  return {
    attemptId,
    applicationId,
    ats: built.app.ats,
    applyUrl: built.app.applyUrl,
    targetHost,
    traceId,
    plan: toFillPlan(FillPlanSchema.parse(built.plan)) as unknown as Record<string, unknown>,
    ...(built.fallbacks.length > 0 ? { fallbacks: [...built.fallbacks] } : {}),
    files,
    passiveChecks: built.passiveChecks,
  };
}
