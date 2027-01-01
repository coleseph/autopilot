/**
 * The Auto lane attempt orchestrator (T-409 design sections 5, 7 and 11). Started from the
 * `workflow.submit` outbox row `transition()` writes when an application enters `auto_ready`.
 * It issues a one-time attempt token, launches one runner container for the attempt, waits for
 * the runner's report (the attempt API settles it), and handles every way an attempt can end
 * without a submit:
 *
 * - before the click: the lane is demoted to One-tap (`demote_lane`), or one fresh attempt is
 *   tried when the runner failed for a reason that is not the form's fault;
 * - after the click (`submit_intent` recorded): never retried. A challenge afterwards is
 *   `submit_interrupted`, and a runner that died or failed is `outcome_unknown`; both leave the
 *   application with the user, who looks for a confirmation email before submitting again.
 *
 * The attempt token never appears in a step result (workflow checkpoints are stored), and the
 * launcher is called outside any database transaction. State changes go through
 * `applyTransition`, so `core/state-machine` still decides what is legal.
 */
import { createHash } from 'node:crypto';
import type { ApplicationEvent, TransitionReason } from '@autopilot/contracts';
import { normalizeHost, vendorForTarget } from '@autopilot/contracts/auto-egress';
import { InvalidTransitionError } from '@autopilot/core';
import {
  activeAttemptOf,
  anySwitchOn,
  applyTransition,
  closeAttempt,
  extensionMayClaim,
  freeRunnerSlot,
  getAttempt,
  issueAttempt,
  loadAutoApplication,
  newAttemptToken,
  raiseApplicationNeedsYou,
  readApplicationHead,
  recordTask,
  takeRunnerSlot,
  type DataAccess,
} from '@autopilot/db';
import { currentOrigin, writeAudit, type Logger } from '@autopilot/observability';
import { launchInTurn } from './cap.js';

/** Starts and watches one runner container. The production port is an ECS task (T-409 part 3). */
export interface RunnerLauncher {
  /** Starts the task with the token in its environment. Idempotent per `attemptId`. */
  launch(req: {
    readonly attemptId: string;
    readonly userId: string;
    readonly applicationId: string;
    readonly targetHost: string;
    readonly token: string;
  }): Promise<{ readonly taskArn: string }>;
  status(taskArn: string): Promise<'running' | 'stopped'>;
  /** Stops the task if it still runs and removes its hand-off. Idempotent. */
  release(ref: { readonly attemptId: string; readonly taskArn: string }): Promise<void>;
}

export interface AutoRunnerDeps {
  readonly data: DataAccess;
  readonly launcher: RunnerLauncher;
  /** False when the user's Auto setting, plan or allowlist no longer allows Auto (fail closed). */
  readonly autoAvailable: (userId: string) => Promise<boolean>;
  /** Reads the global `auto.kill` switch; a read error counts as on. */
  readonly autoKilled?: () => Promise<boolean>;
  readonly now?: () => Date;
  /** Gets one `auto.launch_refused` line per refused target (vendor and a host hash only). */
  readonly logger?: Pick<Logger, 'warn'>;
}

/** Durable-execution hooks: the workflow passes DBOS steps and sleeps, tests pass plain calls. */
export interface AutoControl {
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
}

export interface AutoInput {
  readonly userId: string;
  readonly applicationId: string;
}

export type AutoRunOutcome = 'submitted' | 'demoted' | 'interrupted' | 'unknown' | 'skipped';

/** Two attempts at most, and only while nothing was clicked. */
export const MAX_ATTEMPTS = 2;
/** The runner gets 12 minutes; the attempt token itself lives 15. */
export const RUNNER_DEADLINE_MS = 12 * 60_000;

/** Poll delays: 3, 6, 12 s, then 15 s until the deadline. */
export function runnerPollDelaysMs(): number[] {
  const out: number[] = [];
  let total = 0;
  for (let d = 3_000; total < RUNNER_DEADLINE_MS; d = Math.min(d * 2, 15_000)) {
    out.push(d);
    total += d;
  }
  return out;
}

type Launched =
  | { readonly kind: 'launched'; readonly attemptId: string; readonly taskArn: string }
  | {
      readonly kind: 'skip';
      readonly why: 'not_auto_ready' | 'demoted' | 'duplicate_applied' | 'browser';
    }
  | { readonly kind: 'launch_failed' }
  /** T-759: the hiring system is at its cap of attempts at once. Nothing was issued or started. */
  | { readonly kind: 'at_cap' };

type Finished = {
  readonly settled: boolean;
  readonly outcome: string | null;
  readonly challenge: boolean;
  readonly hadIntent: boolean;
  readonly reasons: readonly string[];
};
type Polled = { readonly kind: 'running' } | ({ readonly kind: 'done' } & Finished);

type MoveResult = 'applied' | 'not_applicable';

function sys(deps: AutoRunnerDeps, input: AutoInput, name: string) {
  return {
    scope: 'workflow_step' as const,
    userId: input.userId,
    reason: `auto.attempt ${name}`,
    trace: currentOrigin(),
  };
}

/** One state change as its own step. A change that no longer applies is reported, never thrown. */
async function move(
  deps: AutoRunnerDeps,
  ctl: AutoControl,
  input: AutoInput,
  name: string,
  event: ApplicationEvent,
  reason: TransitionReason,
  extra?: (tx: Parameters<Parameters<DataAccess['withSystemTx']>[1]>[0]) => Promise<void>,
): Promise<MoveResult> {
  return ctl.step(name, () =>
    deps.data.withSystemTx(sys(deps, input, name), async (tx): Promise<MoveResult> => {
      const head = await readApplicationHead(tx, input.applicationId);
      if (head === null) return 'not_applicable';
      try {
        await applyTransition(tx, {
          applicationId: input.applicationId,
          event,
          actor: 'worker:auto_runner',
          reason,
          trace: currentOrigin(),
        });
      } catch (err) {
        if (err instanceof InvalidTransitionError) return 'not_applicable';
        throw err;
      }
      if (extra) await extra(tx);
      return 'applied';
    }),
  );
}

/** 16 hex characters of SHA-256 over the normalized host: joins log lines without the host. */
export function hostHash(host: string): string {
  return createHash('sha256')
    .update(normalizeHost(host) ?? host.toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

async function killed(deps: AutoRunnerDeps, userId: string): Promise<boolean> {
  try {
    if (deps.autoKilled) return await deps.autoKilled();
    return await deps.data.withUserTx(userId, (tx) => anySwitchOn(tx, ['auto.kill']));
  } catch {
    return true;
  }
}

/** T-957: may the person's own browser send it? An error reads as no, like every send switch. */
async function browserMaySend(deps: AutoRunnerDeps, input: AutoInput): Promise<boolean> {
  try {
    const answer = await deps.data.withUserTx(input.userId, (tx) => extensionMayClaim(tx, input));
    return answer.allowed;
  } catch {
    return false;
  }
}

/** T-952: another copy of this role already went out. Nothing is launched; the user is told. */
async function refuseDuplicate(
  deps: AutoRunnerDeps,
  ctl: AutoControl,
  input: AutoInput,
  n: string,
): Promise<Launched> {
  await move(deps, ctl, input, `duplicate_${n}`, 'raise_needs_you', 'lane_policy', (tx) =>
    raiseApplicationNeedsYou(tx, {
      userId: input.userId,
      applicationId: input.applicationId,
      reason: 'duplicate_applied',
      workflowId: null,
    }).then(() => undefined),
  );
  return { kind: 'skip', why: 'duplicate_applied' };
}

async function launchAttempt(
  deps: AutoRunnerDeps,
  ctl: AutoControl,
  input: AutoInput,
  n: string,
): Promise<Launched> {
  const state = await ctl.step(`load_${n}`, async () => {
    const app = await deps.data.withUserTx(input.userId, (tx) =>
      loadAutoApplication(tx, input.userId, input.applicationId),
    );
    if (app === null || app.state !== 'auto_ready' || app.lane !== 'auto' || app.url === null)
      return { ok: false as const };
    // T-956: a deferred send waits for its day. A `workflow.submit` queued before the deferral
    // launches nothing; the delayed outbox row written by `defer_send` starts a new one on its day.
    if (app.waiting) return { ok: false as const };
    // T-952: another copy of this role already went out; refuse before any task or form.
    if (app.roleSent) return { ok: false as const, duplicate: true as const };
    let host: string;
    try {
      host = new URL(app.url).host;
    } catch {
      return { ok: false as const };
    }
    const off = await killed(deps, input.userId);
    const allowed = (await deps.autoAvailable(input.userId).catch(() => false)) && !off;
    // T-957: closed to the runner but open to the person's own browser: it waits for the browser.
    const browser = !allowed && !off && (await browserMaySend(deps, input));
    return { ok: true as const, host, allowed, browser };
  });
  if (!state.ok && 'duplicate' in state) return refuseDuplicate(deps, ctl, input, n);
  if (!state.ok) return { kind: 'skip', why: 'not_auto_ready' };
  if (state.browser) return { kind: 'skip', why: 'browser' };
  if (!state.allowed) {
    await move(deps, ctl, input, `demote_policy_${n}`, 'demote_lane', 'lane_policy');
    return { kind: 'skip', why: 'demoted' };
  }
  // CO-17: the task runs in its vendor's subnets, which reach only that vendor's exact hosts. A
  // host on no vendor's exact target list never gets a token or a task: audit it and demote.
  const vendor = vendorForTarget(state.host);
  if (vendor === undefined) {
    await move(deps, ctl, input, `pin_refused_${n}`, 'demote_lane', 'lane_policy', (tx) =>
      writeAudit(tx, {
        userId: input.userId,
        actor: 'system:auto_runner',
        action: 'auto.launch_refused',
        target: { type: 'application', id: input.applicationId },
        reason: 'guard',
      }),
    );
    deps.logger?.warn('auto.launch_refused', {
      applicationId: input.applicationId,
      vendor: 'none',
      hostHash: hostHash(state.host),
    });
    return { kind: 'skip', why: 'demoted' };
  }
  // One step: take a place, issue the token, start the task, remember it. The token stays inside
  // this step.
  return ctl.step(
    `launch_${n}`,
    async (): Promise<Launched> => {
      const open = await deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
        activeAttemptOf(tx, input.applicationId),
      );
      // A replay after a crash finds the attempt it already launched and watches that one.
      if (open?.taskArn != null)
        return { kind: 'launched', attemptId: open.attemptId, taskArn: open.taskArn };
      // T-957: the person's browser is sending it. That attempt is never closed from here.
      if (open?.channel === 'extension') return { kind: 'skip', why: 'browser' };
      if (open !== null) {
        if (open.state === 'submit_intent')
          return { kind: 'launched', attemptId: open.attemptId, taskArn: 'none' };
        // Closing it as died does NOT give its place back: a task may have started without being
        // recorded. The place lapses at held_until, after the runner has ended itself.
        await deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
          closeAttempt(tx, open.attemptId, { outcome: 'died' }),
        );
      }
      const token = newAttemptToken(input.userId);
      // T-759 AC 3: the place and the attempt are one transaction. No free place: no attempt, no
      // token, no task. An attempt that cannot be issued gives the place back with the rollback.
      const placed = await deps.data.withSystemTx(sys(deps, input, 'attempt'), async (tx) => {
        if (!(await takeRunnerSlot(tx, vendor, token.attemptId))) return false;
        await issueAttempt(tx, {
          userId: input.userId,
          applicationId: input.applicationId,
          targetHost: state.host,
          token,
        });
        return true;
      });
      if (!placed) return { kind: 'at_cap' };
      try {
        const { taskArn } = await deps.launcher.launch({
          attemptId: token.attemptId,
          userId: input.userId,
          applicationId: input.applicationId,
          targetHost: state.host,
          token: token.token,
        });
        await deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
          recordTask(tx, token.attemptId, taskArn),
        );
        return { kind: 'launched', attemptId: token.attemptId, taskArn };
      } catch {
        // A failed or timed-out RunTask, or a failed recordTask, may follow a task that started, so
        // the place is not given back here: it lapses at held_until (after the runner has ended
        // itself at 10 minutes).
        await deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
          closeAttempt(tx, token.attemptId, { outcome: 'died' }),
        );
        return { kind: 'launch_failed' };
      }
    },
    // Launching is not repeated blindly: the step handles its own failure and replay.
  );
}

function finished(row: NonNullable<Awaited<ReturnType<typeof getAttempt>>>): Finished {
  const r = (row.result ?? {}) as {
    outcome?: unknown;
    challenge?: unknown;
    reasons?: unknown;
  };
  return {
    settled: row.state === 'settled',
    outcome: typeof r.outcome === 'string' ? r.outcome : null,
    challenge: r.challenge !== null && r.challenge !== undefined,
    hadIntent: row.submitIntentAt !== null,
    reasons: Array.isArray(r.reasons) ? r.reasons.filter((x) => typeof x === 'string') : [],
  };
}

async function pollOnce(
  deps: AutoRunnerDeps,
  input: AutoInput,
  attemptId: string,
  taskArn: string,
  last: boolean,
): Promise<Polled> {
  const read = () =>
    deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) => getAttempt(tx, attemptId));
  let row = await read();
  if (row === null)
    return {
      kind: 'done',
      settled: false,
      outcome: null,
      challenge: false,
      hadIntent: false,
      reasons: [],
    };
  const over = () => row?.state === 'settled' || row?.state === 'expired';
  if (!over()) {
    const gone =
      last ||
      (taskArn !== 'none' &&
        (await deps.launcher.status(taskArn).catch(() => 'running')) === 'stopped');
    if (gone) {
      row = (await read()) ?? row;
      if (!over()) {
        // The runner is gone without a report: close the attempt as died. After the click that
        // settles it (unknown outcome); before it, it just expires.
        await deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
          closeAttempt(tx, attemptId, { outcome: 'died' }),
        );
        row = (await read()) ?? row;
      }
    }
  }
  if (!over()) return { kind: 'running' };
  return { kind: 'done', ...finished(row) };
}

type Decision = 'submitted' | 'retry' | AutoRunOutcome;

async function decide(
  deps: AutoRunnerDeps,
  ctl: AutoControl,
  input: AutoInput,
  n: number,
  f: Finished,
): Promise<Decision> {
  const k = String(n);
  if (f.settled && f.outcome === 'submitted') return 'submitted';
  if (f.hadIntent) {
    // The click may have happened. Never retry.
    if (f.settled && f.outcome === 'challenge') {
      await move(
        deps,
        ctl,
        input,
        `interrupted_${k}`,
        'submit_interrupted',
        'submit_interrupted',
        (tx) =>
          raiseApplicationNeedsYou(tx, {
            userId: input.userId,
            applicationId: input.applicationId,
            reason: 'submit_interrupted',
            workflowId: null,
          }).then(() => undefined),
      );
      return 'interrupted';
    }
    await move(deps, ctl, input, `unknown_${k}`, 'submit_failed_final', 'outcome_unknown');
    return 'unknown';
  }
  if (f.outcome === 'challenge') {
    await move(deps, ctl, input, `demote_challenge_${k}`, 'demote_lane', 'captcha_or_login_wall');
    return 'demoted';
  }
  if (f.reasons.includes('submit_without_intent')) {
    // The runner claimed a submit it never passed the click gate for. The employer may already
    // have the application, so: no retry, and the lane is demoted to One-tap (the API audited it).
    await move(deps, ctl, input, `anomaly_${k}`, 'demote_lane', 'lane_policy');
    return 'demoted';
  }
  if (f.outcome === 'refused') {
    // `not_ready` means the application moved on meanwhile: nothing to demote.
    if (!f.reasons.every((r) => r === 'not_ready'))
      await move(deps, ctl, input, `demote_refused_${k}`, 'demote_lane', 'lane_policy');
    return f.reasons.every((r) => r === 'not_ready') ? 'skipped' : 'demoted';
  }
  if (n + 1 < MAX_ATTEMPTS) return 'retry';
  // T-956 part 6 (W2 on #899): the click gate may have deferred the send before this last runner
  // died. A waiting application keeps its lane and goes out on its day; it is not demoted.
  const waiting = await ctl.step(`waiting_${k}`, async () => {
    const app = await deps.data.withUserTx(input.userId, (tx) =>
      loadAutoApplication(tx, input.userId, input.applicationId),
    );
    return app?.waiting === true;
  });
  if (waiting) return 'skipped';
  await move(deps, ctl, input, `demote_exhausted_${k}`, 'demote_lane', 'retries_exhausted');
  return 'demoted';
}

export async function runAutoAttempt(
  deps: AutoRunnerDeps,
  ctl: AutoControl,
  input: AutoInput,
): Promise<AutoRunOutcome> {
  for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
    const launched = await launchInTurn(
      ctl,
      n,
      (tag) => launchAttempt(deps, ctl, input, tag),
      () => deps.logger?.warn('auto.launch_waits_at_cap', { applicationId: input.applicationId }),
    );
    if (launched.kind === 'skip') return launched.why === 'demoted' ? 'demoted' : 'skipped';
    let f: Finished;
    if (launched.kind !== 'launched') {
      f = { settled: false, outcome: null, challenge: false, hadIntent: false, reasons: [] };
    } else {
      const delays = runnerPollDelaysMs();
      let polled: Polled = { kind: 'running' };
      for (let i = 0; i <= delays.length; i += 1) {
        const last = i === delays.length;
        polled = await ctl.step(`poll_${String(n)}_${String(i)}`, () =>
          pollOnce(deps, input, launched.attemptId, launched.taskArn, last),
        );
        if (polled.kind === 'done') break;
        const delay = delays[i];
        if (delay !== undefined) await ctl.sleep(delay);
      }
      // True only when the release call returned: then the task is stopped. A failed StopTask
      // leaves the place to lapse at held_until, never given back while the task may still run.
      const stopped = await ctl.step(`release_${String(n)}`, () =>
        deps.launcher.release({ attemptId: launched.attemptId, taskArn: launched.taskArn }).then(
          () => true,
          () => false,
        ),
      );
      // taskArn 'none' is a replay that never saw the task: nothing was stopped, so nothing is freed.
      if (stopped && launched.taskArn !== 'none')
        await ctl.step(`free_${String(n)}`, () =>
          deps.data.withSystemTx(sys(deps, input, 'attempt'), (tx) =>
            freeRunnerSlot(tx, launched.attemptId),
          ),
        );
      if (polled.kind !== 'done') throw new Error('runner poll ended without a result');
      f = polled;
    }
    const d = await decide(deps, ctl, input, n, f);
    if (d !== 'retry') return d === 'submitted' ? 'submitted' : d;
  }
  return 'demoted';
}
