/**
 * One Auto attempt, start to report (T-409 sections 5 to 7). Pure over its ports, so the same
 * code runs against the fixture site in tests and against Chromium in the container.
 *
 * Order of events, and what each exit tells the server:
 *   bundle -> host pin -> open page -> challenge scan (no action on the page if one is there)
 *   -> fill -> adapter.submit (the SubmitGate asks the server for the click gate) -> report.
 * The runner never retries, never touches a challenge, and reports only counts and enums: no
 * field value, no page text, no URL path.
 */
import {
  challengeClassOf,
  createSubmitGate,
  detectChallenges,
  FillPlanSchema,
  toFillPlan,
  type AtsAdapter,
  type AtsKind,
  type BrowserDriver,
  type CheckVendor,
  type Deployment,
  type FillPlan,
  type GuardLogger,
  type UploadFile,
} from '@autopilot/ats-core';
import type { AutoAttemptResultBody, AutoBundle, AutoCheckClass } from '@autopilot/contracts';
import type { AttemptApi } from './api.js';

export interface OpenedPage {
  readonly driver: BrowserDriver;
  /** The page's current URL host, for the end-of-run redirect check. */
  host(): string | null;
  /**
   * The bot check vendors a request of this page could not reach (blocked by us or failed), by
   * name only. Not empty means the page's check may be missing: the page is unclassified.
   */
  blockedChecks(): readonly CheckVendor[];
  close(): Promise<void>;
}

export interface RunnerDeps {
  readonly api: AttemptApi;
  readonly adapters: Readonly<Record<AtsKind, AtsAdapter>>;
  /** Opens a fresh context (route guard installed) and navigates to `url`. */
  open(url: string, targetHost: string): Promise<OpenedPage>;
  readonly deployment?: Deployment;
  readonly logger?: GuardLogger;
}

type Result = AutoAttemptResultBody;
const EMPTY: Omit<Result, 'outcome' | 'challenge'> = {
  endHost: null,
  filled: 0,
  needsYou: 0,
  issues: 0,
};

const done = (outcome: Result['outcome'], more: Partial<Result> = {}): Result => ({
  ...EMPTY,
  challenge: null,
  outcome,
  ...more,
});

function fileLoader(plan: FillPlan, bundle: AutoBundle) {
  const bySignature = new Map(bundle.files.map((f) => [f.ref, f]));
  const byFileId = new Map<string, AutoBundle['files'][number]>();
  for (const op of plan.ops)
    if (op.kind === 'attach') {
      const file = bySignature.get(op.signature);
      if (file) byFileId.set(op.file.fileId, file);
    }
  return (handle: { readonly fileId: string }): Promise<UploadFile> => {
    const file = byFileId.get(handle.fileId);
    if (file === undefined) return Promise.reject(new Error('file not in the bundle'));
    return Promise.resolve({
      name: file.name,
      mimeType: file.mimeType,
      bytes: new Uint8Array(Buffer.from(file.contentBase64, 'base64')),
    });
  };
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

/** Runs the attempt and reports once. Never throws: a failure is reported as `failed`. */
export interface Reported {
  readonly result: Result;
  /** False when the final POST failed: the process must then exit non-zero. */
  readonly delivered: boolean;
}

export async function runAttempt(deps: RunnerDeps): Promise<Reported> {
  const held: { page: OpenedPage | null } = { page: null };
  let report: Result;
  try {
    const bundle = await deps.api.bundle();
    report = await attempt(deps, bundle, (p) => {
      held.page = p;
    });
  } catch {
    report = done('failed', { endHost: held.page?.host() ?? null });
  } finally {
    await held.page?.close().catch(() => undefined);
  }
  const delivered = await deps.api.result(report).then(
    () => true,
    () => false,
  );
  return { result: report, delivered };
}

async function attempt(
  deps: RunnerDeps,
  bundle: AutoBundle,
  hold: (page: OpenedPage) => void,
): Promise<Result> {
  const adapter = deps.adapters[bundle.ats];
  const parsed = FillPlanSchema.safeParse(bundle.plan);
  // The server pinned the host; a bundle that disagrees with itself is not trusted.
  if (!parsed.success || hostOf(bundle.applyUrl) !== bundle.targetHost.toLowerCase())
    return done('aborted');
  if (adapter.detect(new URL(bundle.applyUrl)) === null && deps.deployment?.isProd === true)
    return done('aborted');
  const plan = toFillPlan(parsed.data);
  const page = await deps.open(bundle.applyUrl, bundle.targetHost);
  hold(page);
  const driver = page.driver;
  const end = () => page.host();
  // T-1022: the early answer of the system's switch, from the server with the bundle. Only an
  // exact `true` lets the run go on past an invisible check, and it goes to all the places that
  // stop on a check together: this look, the fill, the submit and the gate. It permits no click:
  // the server reads the switch again when the click is asked for, with the class sent below.
  const passiveOpen = (bundle.passiveChecks as unknown) === true;
  // A challenge already on the page: no action at all (AC 1).
  const first = await adapter.verify(driver, { passiveChecksOpen: passiveOpen });
  const early = first.find((i) => i.kind === 'challenge');
  if (early) return done('challenge', { challenge: challengeKind(early.detail), endHost: end() });
  // A check that could not load can leave no trace on the page (ADR-0034): the page is then
  // unclassified, and the run stops as for a check a person would see. Asked again before the
  // fill is relied on and at the click, because a check may load late.
  const unclassified = () => page.blockedChecks().length > 0;
  const stop = (more: Partial<Result> = {}) =>
    done('challenge', { ...more, challenge: 'captcha', endHost: end() });
  if (unclassified()) return stop();

  const filled = await adapter.fill(driver, plan, {
    traceId: bundle.traceId,
    loadFile: fileLoader(plan, bundle),
    fallbacks: new Map((bundle.fallbacks ?? []).map((f) => [f.signature, f.value])),
    passiveChecksOpen: passiveOpen,
  });
  if (filled.status === 'needs_you')
    return done('challenge', {
      challenge: challengeKind(filled.challenges[0]?.kind),
      filled: filled.filled.length,
      endHost: end(),
    });
  const counts = {
    filled: filled.filled.length,
    needsYou: plan.needsYou.length,
    issues: filled.issues.length,
    ...(filled.fellBack.length > 0 ? { plainAddressUsed: true as const } : {}),
  };
  if (unclassified()) return stop(counts);
  if (!plan.complete || filled.status !== 'filled')
    return done('aborted', { ...counts, endHost: end() });

  // One call to the server's click gate answers the approval and the lane together (T-955): it holds the
  // approval row lock in the transaction that records `submit_intent`, so a withdrawal cannot slip between.
  // The answer is read once; the gate's approval step and lane step both use it.
  let intent: ReturnType<typeof deps.api.submitIntent> | undefined;
  // The class the click is asked for. The gate asks its switch only for a page whose checks are
  // all invisible, and before the approval step, so by the time the server is asked this is set.
  let seen: AutoCheckClass = 'none';
  // Set when the page no longer shows the class the server was asked about: no click follows.
  const lastLook = { changed: false };
  const clickGate = () => (intent ??= deps.api.submitIntent(seen));
  const gate = createSubmitGate({
    passiveChecksOpen: () => {
      seen = 'passive';
      return Promise.resolve(passiveOpen);
    },
    // The server re-reads the switch inside the click gate and refuses; nothing here can skip it.
    autoKilled: () => Promise.resolve(false),
    approvalCheck: async () => {
      // The last look before the click: no permission is asked for a page we cannot classify.
      if (unclassified()) return { covered: false, reason: 'check_not_classified' };
      const decision = await clickGate();
      return decision.allowed || decision.reason !== 'approval_not_covered'
        ? { covered: true }
        : { covered: false, reason: decision.reason };
    },
    laneRecheck: async () => {
      const decision = await clickGate();
      // The permission was a round trip: a check asked for meanwhile means no click. The intent
      // is marked by now, so the run reports a challenge and the worker treats it as interrupted.
      if (decision.allowed && unclassified())
        return { lane: 'one_tap', policyVersion: 'check_not_classified' };
      // The last look (T-1022): the page must still show the class the server said yes to.
      if (decision.allowed && (await classNow(driver)) !== seen) {
        lastLook.changed = true;
        return { lane: 'one_tap', policyVersion: 'check_class_changed' };
      }
      return decision.allowed
        ? { lane: 'auto', policyVersion: decision.policyVersion }
        : { lane: 'one_tap', policyVersion: decision.reason };
    },
    ...(deps.deployment ? { deployment: deps.deployment } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
  });
  const submitted = await adapter.submit(driver, gate, {
    applicationId: bundle.applicationId,
    traceId: bundle.traceId,
    passiveChecksOpen: passiveOpen,
  });
  const base = { ...counts, endHost: end() };
  // Only while nothing was clicked. After the click the report stays what the page showed, so a
  // send that was not confirmed is still `failed` and the pilot records it as unclear.
  const clicked =
    submitted.status === 'submitted' ||
    submitted.status === 'rejected' ||
    (submitted.status === 'needs_you' && submitted.afterSubmit);
  if (!clicked && (unclassified() || lastLook.changed)) return stop(counts);
  switch (submitted.status) {
    case 'submitted':
      // Confirmed, but a check was asked for after the last look (some forms load it on Submit):
      // the send stands and the report says a check was there, so it is never counted as clean.
      return done('submitted', unclassified() ? { ...base, challenge: 'captcha' } : base);
    case 'refused':
      return done('refused', base);
    case 'needs_you':
      return done('challenge', {
        ...base,
        challenge: challengeKind(submitted.challenges[0]?.kind),
      });
    case 'not_ready':
      return done('aborted', { ...base, issues: submitted.issues.length });
    case 'rejected':
      return done('failed', { ...base, issues: submitted.issues.length });
  }
}

/** The kind of check on the page now: read from the page's frames and markers, nothing touched. */
async function classNow(driver: BrowserDriver): Promise<'none' | 'passive' | 'interactive'> {
  return challengeClassOf(detectChallenges(await driver.snapshot())) ?? 'none';
}

const CHALLENGES = ['captcha', 'email_code', 'login_wall'] as const;
function challengeKind(kind: string | undefined): Result['challenge'] {
  return (CHALLENGES as readonly (string | undefined)[]).includes(kind)
    ? (kind as Result['challenge'])
    : 'other';
}
