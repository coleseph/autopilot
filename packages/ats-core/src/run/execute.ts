/**
 * Executing a reviewed FillPlan (T-405). Runtime-agnostic: the same code runs in the extension
 * (DOM driver) and in the Auto runner (Playwright driver).
 *
 * Safety rules, each with a test:
 * - Before any action and on every step, the page is checked for challenges. A hit stops the
 *   run at once with `needs_you`; nothing more is done on that page.
 * - Only ops in the plan are executed, matched to the live page by signature (TM-EXT-02).
 *   A signature that maps to two live fields is ambiguous and is not filled.
 * - Hidden, zero-size or inert controls are never filled (honeypots, other steps).
 * - Multi-step forms advance only through the adapter's "next" button, after the visible
 *   fields of the current step are filled.
 */
import { detectChallenges, stoppingChallenges, type Challenge } from '../dom/challenges.js';
import type { DomSnapshot } from '../dom/snapshot.js';
import type { BrowserDriver, UploadFile } from '../driver/types.js';
import type { FormField, FormSchema } from '../form/schema.js';
import type { FileHandle, FillOp, FillPlan } from '../plan/types.js';
import { newTrace, type FillTrace, type TraceOutcome } from './trace.js';

export interface PageSpec {
  /** Pure DOM parser of the adapter. */
  parseForm(snap: DomSnapshot): FormSchema;
  /** Selector of a visible "next step" button, or null on the last (or only) step. */
  nextStep(snap: DomSnapshot): string | null;
}

export interface ExecuteDeps {
  readonly traceId: string;
  readonly loadFile: (file: FileHandle) => Promise<UploadFile>;
  /** Upper bound on form steps, so a looping page cannot keep the run alive. */
  readonly maxSteps?: number;
  /** Take masked screenshots at start and end (Playwright only). */
  readonly screenshots?: boolean;
  readonly onScreenshot?: (label: string, bytes: Uint8Array) => void;
  /**
   * Go on past a passive bot check without touching it (T-954, ADR-0034). The extension sets it,
   * because a person presses Submit there (T-889); the runner only when the system's
   * T-959 switch is on. Absent or false, every check stops the fill as before.
   */
  readonly passiveChecksOpen?: boolean;
  /**
   * T-1014: a second value for a text field, by signature, used when the form marks the first one as
   * wrong before anything was submitted. Approved together with the first one. Used once in a run
   * and for all of these fields together, so that "email" and "repeat your email" stay the same.
   */
  readonly fallbacks?: ReadonlyMap<string, string>;
}

export interface FillIssue {
  readonly signature: string;
  readonly label: string;
  readonly reason: Exclude<TraceOutcome, 'filled' | 'fell_back'>;
}

export type FillResult =
  | {
      readonly status: 'filled' | 'partial';
      readonly filled: readonly string[];
      readonly issues: readonly FillIssue[];
      /** The form refused the first value of these fields, and they now hold the second one. */
      readonly fellBack: readonly string[];
      readonly trace: FillTrace;
    }
  | {
      readonly status: 'needs_you';
      readonly reason: 'challenge';
      readonly challenges: readonly Challenge[];
      readonly filled: readonly string[];
      readonly trace: FillTrace;
    };

/** Selectors to mask in screenshots: S3 sections, every file input, and S2/S3 ops. */
export function maskSelectors(schema: FormSchema, plan?: FillPlan): string[] {
  const sensitiveOps = new Set(
    (plan?.ops ?? []).filter((o) => o.sensitivity !== 'S1').map((o) => o.signature),
  );
  const out: string[] = [];
  for (const f of schema.fields) {
    if (!f.locator) continue;
    if (
      f.sensitivity === 'S3' ||
      f.family === 'file' ||
      sensitiveOps.has(f.signature) ||
      f.family === 'long_text'
    ) {
      out.push(f.locator.selector, ...Object.values(f.locator.options ?? {}));
    }
  }
  return [...new Set(out)];
}

function bySignature(schema: FormSchema): Map<string, FormField[]> {
  const map = new Map<string, FormField[]>();
  for (const f of schema.fields) map.set(f.signature, [...(map.get(f.signature) ?? []), f]);
  return map;
}

async function apply(
  driver: BrowserDriver,
  field: FormField,
  op: FillOp,
  deps: ExecuteDeps,
): Promise<TraceOutcome> {
  const loc = field.locator;
  if (!loc) return 'field_missing';
  const optionSel = (label: string) => loc.options?.[label];
  switch (op.kind) {
    case 'type':
      if (field.family !== 'text' && field.family !== 'long_text') return 'error';
      await driver.typeText(loc.selector, op.value);
      return 'filled';
    case 'choose': {
      if (field.family !== 'single') return 'error';
      if (loc.options) {
        const sel = optionSel(op.option);
        if (sel === undefined) return 'option_missing';
        await driver.setChecked(sel, true);
      } else {
        if (!field.options.some((o) => o.label === op.option)) return 'option_missing';
        await driver.selectOption(loc.selector, op.option);
      }
      return 'filled';
    }
    case 'choose_many': {
      if (field.family !== 'multi' || !loc.options) return 'error';
      const sels = op.options.map(optionSel);
      if (sels.some((s) => s === undefined)) return 'option_missing';
      for (const [label, sel] of Object.entries(loc.options)) {
        await driver.setChecked(sel, op.options.includes(label));
      }
      return 'filled';
    }
    case 'check':
      if (field.family !== 'boolean') return 'error';
      await driver.setChecked(loc.selector, op.checked);
      return 'filled';
    case 'attach':
      if (field.family !== 'file') return 'error';
      await driver.setFile(loc.selector, await deps.loadFile(op.file));
      return 'filled';
  }
}

interface StepState {
  readonly step: number;
  readonly trace: FillTrace;
  readonly filled: string[];
  readonly issues: FillIssue[];
  /** Fields that hold their second value. Filled once in a run, or not at all. */
  readonly fellBack: string[];
  readonly deps: ExecuteDeps;
}

/** Fills every pending op whose field is visible and unambiguous on the current step. */
async function fillVisible(
  driver: BrowserDriver,
  fields: Map<string, FormField[]>,
  pending: Map<string, FillOp>,
  st: StepState,
): Promise<Challenge[]> {
  const { step, trace, filled, issues, deps } = st;
  for (const [signature, op] of [...pending]) {
    const matches = fields.get(signature) ?? [];
    const event = (outcome: TraceOutcome) =>
      trace.events.push({
        at: Date.now(),
        step,
        signature,
        op: op.kind,
        sensitivity: op.sensitivity,
        outcome,
      });
    if (matches.length === 0) continue;
    if (matches.length > 1 || matches[0]?.locator?.duplicate) {
      event('ambiguous_field');
      issues.push({ signature, label: op.label, reason: 'ambiguous_field' });
      pending.delete(signature);
      continue;
    }
    const field = matches[0] as FormField;
    if (!field.locator?.visible) continue; // maybe on a later step; decided at the end
    let outcome: TraceOutcome;
    try {
      outcome = await apply(driver, field, op, deps);
    } catch {
      outcome = 'error';
    }
    event(outcome);
    pending.delete(signature);
    if (outcome === 'filled') filled.push(signature);
    else if (outcome !== 'fell_back') issues.push({ signature, label: op.label, reason: outcome });
    // A challenge can appear in reaction to input (e.g. after the email field): stop at once.
    const appeared = stoppingChallenges(
      detectChallenges(await driver.snapshot()),
      deps.passiveChecksOpen,
    );
    if (appeared.length > 0) return appeared;
  }
  return [];
}

/**
 * Puts the second values in when the form refuses a first one. Returns the signatures it changed, or
 * none: no refusal, or one of the fields is on a step that was left, where it cannot be changed too.
 * Then the refusal stays on the page and the person gets the form.
 */
async function fallBack(
  driver: BrowserDriver,
  snap: DomSnapshot,
  live: FormSchema,
  pending: Map<string, FillOp>,
  st: StepState,
): Promise<string[]> {
  const second = st.deps.fallbacks ?? new Map<string, string>();
  const typed = st.filled.filter((s) => second.has(s));
  const fields = bySignature(live);
  const places = typed.map((s) => fields.get(s)?.[0]?.locator);
  const refused = new Set(snap.controls.filter((c) => c.invalid).map((c) => c.selector));
  if (!places.some((l) => l !== undefined && refused.has(l.selector))) return [];
  if (!places.every((l) => l?.visible === true)) return [];
  for (const [i, signature] of typed.entries()) {
    let outcome: TraceOutcome = 'fell_back';
    try {
      await driver.typeText(places[i]?.selector ?? '', second.get(signature) ?? '');
    } catch {
      outcome = 'error';
      st.issues.push({
        signature,
        label: fields.get(signature)?.[0]?.label ?? '',
        reason: outcome,
      });
    }
    st.trace.events.push({
      at: Date.now(),
      step: st.step,
      signature,
      op: 'type',
      sensitivity: 'S2',
      outcome,
    });
  }
  for (const [signature, op] of pending) {
    const value = second.get(signature);
    if (op.kind === 'type' && value !== undefined) pending.set(signature, { ...op, value });
  }
  return typed;
}

/** After the fields of a step, and again on the next page: some forms only look when it is left. */
async function secondValues(
  driver: BrowserDriver,
  spec: PageSpec,
  pending: Map<string, FillOp>,
  st: StepState,
  seen?: DomSnapshot,
): Promise<Challenge[]> {
  if (st.fellBack.length > 0 || !st.filled.some((s) => st.deps.fallbacks?.has(s))) return [];
  const now = seen ?? (await driver.snapshot());
  st.fellBack.push(...(await fallBack(driver, now, spec.parseForm(now), pending, st)));
  if (st.fellBack.length === 0) return [];
  return stoppingChallenges(detectChallenges(await driver.snapshot()), st.deps.passiveChecksOpen);
}

function stopForChallenge(challenges: Challenge[], filled: string[], trace: FillTrace): FillResult {
  trace.challenges.push(...challenges.map((c) => `${c.kind}:${c.evidence}`));
  return { status: 'needs_you', reason: 'challenge', challenges, filled, trace };
}

export async function executeFillPlan(
  driver: BrowserDriver,
  plan: FillPlan,
  spec: PageSpec,
  deps: ExecuteDeps,
): Promise<FillResult> {
  const trace = newTrace(deps.traceId, driver.runtime);
  const pending = new Map(plan.ops.map((o) => [o.signature, o]));
  const filled: string[] = [];
  const issues: FillIssue[] = [];
  const fellBack: string[] = [];
  const maxSteps = deps.maxSteps ?? 10;
  const shoot = async (label: string, schema: FormSchema) => {
    if (!deps.screenshots) return;
    const bytes = await driver.screenshot(maskSelectors(schema, plan));
    if (bytes === null) return;
    trace.screenshots.push({ label, bytes: bytes.length });
    deps.onScreenshot?.(label, bytes);
  };

  for (let step = 0; step < maxSteps; step++) {
    const snap = await driver.snapshot();
    const challenges = stoppingChallenges(detectChallenges(snap), deps.passiveChecksOpen);
    if (challenges.length > 0) return stopForChallenge(challenges, filled, trace);
    const live = spec.parseForm(snap);
    if (step === 0) await shoot('before', live);
    const fields = bySignature(live);
    const st: StepState = { step, trace, filled, issues, fellBack, deps };
    const before = await secondValues(driver, spec, pending, st, snap);
    if (before.length > 0) return stopForChallenge(before, filled, trace);
    const visible = await fillVisible(driver, fields, pending, st);
    const appeared = visible.length > 0 ? visible : await secondValues(driver, spec, pending, st);
    if (appeared.length > 0) return stopForChallenge(appeared, filled, trace);
    const next = pending.size > 0 ? spec.nextStep(snap) : null;
    if (next === null) {
      // Whatever is left is hidden or absent on the final step: never filled.
      for (const [signature, op] of pending) {
        const live2 = fields.get(signature);
        const reason = live2?.length ? 'hidden_field' : 'field_missing';
        trace.events.push({
          at: Date.now(),
          step,
          signature,
          op: op.kind,
          sensitivity: op.sensitivity,
          outcome: reason,
        });
        issues.push({ signature, label: op.label, reason });
      }
      await shoot('after', live);
      return { status: issues.length ? 'partial' : 'filled', filled, issues, fellBack, trace };
    }
    await driver.click(next);
  }
  for (const [signature, op] of pending)
    issues.push({ signature, label: op.label, reason: 'field_missing' });
  return { status: 'partial', filled, issues, fellBack, trace };
}

/** Moves a multi-step form back to its last step after a fill (submit lives there). */
export async function advanceToLastStep(
  driver: BrowserDriver,
  spec: PageSpec,
  maxSteps = 10,
  passiveChecksOpen = false,
): Promise<DomSnapshot> {
  let snap = await driver.snapshot();
  for (let i = 0; i < maxSteps; i++) {
    if (stoppingChallenges(detectChallenges(snap), passiveChecksOpen).length) return snap;
    const next = spec.nextStep(snap);
    if (next === null) return snap;
    await driver.click(next);
    snap = await driver.snapshot();
  }
  return snap;
}
