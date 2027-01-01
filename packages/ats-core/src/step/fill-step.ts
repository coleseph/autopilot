/**
 * Filling the step on screen (T-754 D3, D4): one call plans, one call fills, and both return.
 *
 * There is no loop over steps, no timer and no observer here, and the spec has no next-step or
 * submit button: the code that can move a form on is not in this folder (the dependency rule
 * `step-fill-never-navigates` and the bundle test keep it out). After every write the page is read
 * again; if the step changed or a check appeared, the fill stops at once.
 *
 * What leaves the browser is only what `asks` lists: our own answer keys and the keys of questions
 * the person already saved an answer to (D7). Labels, option texts and selectors stay here.
 */
import type { DomSnapshot } from '../dom/snapshot.js';
import type { UploadFile } from '../driver/types.js';
import type { StepDriver, WriteOutcome } from './driver.js';
import { readStep, type StepField } from './layout.js';
import { neverFillClass } from './never-fill.js';
import { pageKindOf, type PageKind, type PageKindSpec } from './page-kind.js';
import { STEP_S3_KEYS, type StepSystem } from './systems.js';

export interface StepTenant {
  readonly tenant: string;
  /** The job the address names, when it names one. */
  readonly job: string | null;
}

export interface StepKey {
  /** Our answer key, from the adapter's reviewed table of the vendor's fixed field names. */
  readonly key: string;
  /** A sensitive answer: asked for only when the key is on the one list of D10. */
  readonly sensitive?: boolean;
  /** For choices: our canonical value to the option labels that mean it, exactly. */
  readonly vocabulary?: Readonly<Record<string, readonly string[]>>;
}

export interface StepSpec extends PageKindSpec {
  readonly system: StepSystem;
  /** The system, tenant and job of an address; null for any address that is not this vendor's. */
  tenantOf(url: URL): StepTenant | null;
  /** Names the step, so a page that moved on is noticed. Built from structure, never from values. */
  stepId(snap: DomSnapshot): string;
  keyFor(field: StepField): StepKey | null;
  /** A field the adapter knows moves the page on when answered: it is the person's (D4). */
  movesOn?(field: StepField): boolean;
  /** A file slot the site already holds a file in, told by structure and never by a name (D6). */
  fileSlotOccupied?(snap: DomSnapshot, field: StepField): boolean;
  readonly navMarkers?: readonly string[];
}

export interface SavedQuestions {
  /** Keys of the questions this person saved an answer to, as the server returned them. */
  readonly keys: ReadonlySet<string>;
  keyOf(field: StepField): string;
}

export interface StepAsk {
  readonly fieldId: string;
  readonly key: string;
  readonly vocabulary?: Readonly<Record<string, readonly string[]>>;
}

export interface YoursField {
  readonly fieldId: string;
  readonly label: string;
  readonly required: boolean;
  readonly why: 'unknown' | 'never' | 'sensitive' | 'moves_on' | 'ambiguous' | 'file_here';
}

export type StepRefusal = 'wrong_place' | 'account' | 'check' | 'confirmation' | 'unknown';

export type StepPlan =
  | { readonly ok: false; readonly reason: StepRefusal }
  | {
      readonly ok: true;
      readonly stepId: string;
      readonly asks: readonly StepAsk[];
      /** For the panel only; never sent. */
      readonly yours: readonly YoursField[];
    };

/** The script checks its own address first (D12): same tenant, and the same job when one is named. */
export function atPinnedPlace(href: string, spec: StepSpec, pinned: StepTenant): boolean {
  let here: StepTenant | null;
  try {
    here = spec.tenantOf(new URL(href));
  } catch {
    return false;
  }
  if (here === null || here.tenant !== pinned.tenant) return false;
  return here.job === null || pinned.job === null || here.job === pinned.job;
}

const REFUSAL: Readonly<Record<Exclude<PageKind, 'form_step'>, StepRefusal>> = {
  account: 'account',
  check: 'check',
  confirmation: 'confirmation',
  unknown: 'unknown',
};

const isNever = (field: StepField): boolean =>
  neverFillClass({ ...field, id: field.htmlId }) !== null;

function classify(
  field: StepField,
  snap: DomSnapshot,
  spec: StepSpec,
  saved: SavedQuestions,
): StepAsk | YoursField['why'] {
  if (isNever(field)) return 'never';
  if (spec.movesOn?.(field) === true) return 'moves_on';
  if (field.family === 'file' && spec.fileSlotOccupied?.(snap, field) === true) return 'file_here';
  const known = spec.keyFor(field);
  if (known !== null) {
    if (known.sensitive === true && !STEP_S3_KEYS.includes(known.key)) return 'sensitive';
    return {
      fieldId: field.id,
      key: known.key,
      ...(known.vocabulary === undefined ? {} : { vocabulary: known.vocabulary }),
    };
  }
  const question = saved.keyOf(field);
  return saved.keys.has(question) ? { fieldId: field.id, key: question } : 'unknown';
}

/**
 * What to ask the server for on this step. Nothing is planned on a page that is not a recognised
 * form step at the pinned tenant.
 */
export function planStep(
  snap: DomSnapshot,
  spec: StepSpec,
  at: { readonly href: string; readonly pinned: StepTenant },
  saved: SavedQuestions,
): StepPlan {
  if (!atPinnedPlace(at.href, spec, at.pinned)) return { ok: false, reason: 'wrong_place' };
  const kind = pageKindOf(snap, spec);
  if (kind !== 'form_step') return { ok: false, reason: REFUSAL[kind] };
  const asks: StepAsk[] = [];
  const yours: YoursField[] = [];
  const mine = (f: StepField, why: YoursField['why']): void => {
    yours.push({ fieldId: f.id, label: f.label, required: f.required, why });
  };
  const fields = readStep(snap);
  for (const field of fields) {
    const verdict = classify(field, snap, spec, saved);
    if (typeof verdict === 'string') mine(field, verdict);
    else asks.push(verdict);
  }
  // One answer for two fields is ambiguous: neither is filled (TM-EXT-02).
  const count = new Map<string, number>();
  for (const a of asks) count.set(a.key, (count.get(a.key) ?? 0) + 1);
  const clear = asks.filter((a) => count.get(a.key) === 1);
  for (const a of asks) {
    const field = fields.find((f) => f.id === a.fieldId);
    if (count.get(a.key) !== 1 && field !== undefined) mine(field, 'ambiguous');
  }
  return { ok: true, stepId: spec.stepId(snap), asks: clear, yours };
}

export type StepValue =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'choice'; readonly choice: string }
  | { readonly kind: 'choices'; readonly chosen: readonly string[] }
  | { readonly kind: 'file'; readonly file: UploadFile };

export interface StepCounts {
  filled: number;
  hadSomething: number;
  yours: number;
  never: number;
}

export interface StepResult {
  readonly status: 'filled' | 'page_moved' | 'check' | StepRefusal;
  readonly counts: Readonly<StepCounts>;
  /** Our own keys that were typed in. No label, no value. */
  readonly filledKeys: readonly string[];
}

const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The members of a choice field that mean `value`: through the vocabulary, or the exact label. */
function targetsFor(field: StepField, ask: StepAsk, value: string): string[] {
  const accepted = (ask.vocabulary?.[value] ?? [value]).map(tidy);
  return field.choices.filter((c) => accepted.includes(tidy(c.label))).map((c) => c.selector);
}

function selectLabel(field: StepField, ask: StepAsk, value: string): string | null {
  const accepted = (ask.vocabulary?.[value] ?? [value]).map(tidy);
  const matches = field.choices.filter((c) => accepted.includes(tidy(c.label)));
  return matches.length === 1 ? (matches[0]?.label ?? null) : null;
}

function writeChoices(
  driver: StepDriver,
  field: StepField,
  ask: StepAsk,
  values: readonly string[],
  nav: readonly string[],
): WriteOutcome {
  const targets = values.map((v) => targetsFor(field, ask, v));
  if (targets.some((t) => t.length !== 1)) return 'option_missing';
  return driver.chooseIfEmpty(
    field.choices.map((c) => c.selector),
    targets.flat(),
    nav,
  );
}

function write(
  driver: StepDriver,
  field: StepField,
  ask: StepAsk,
  value: StepValue,
  nav: readonly string[],
): WriteOutcome {
  const textual = field.family === 'text' || field.family === 'long_text';
  if (value.kind === 'text' && textual) return driver.typeIfEmpty(field.id, value.text);
  if (value.kind === 'file' && field.family === 'file')
    return driver.attachIfEmpty(field.id, value.file);
  if (value.kind === 'choice' && field.family === 'select') {
    const label = selectLabel(field, ask, value.choice);
    return label === null ? 'option_missing' : driver.selectIfEmpty(field.id, label);
  }
  if (value.kind === 'choice' && (field.family === 'radio' || field.family === 'checkbox'))
    return writeChoices(driver, field, ask, [value.choice], nav);
  if (value.kind === 'choices' && field.family === 'checkboxes')
    return writeChoices(driver, field, ask, value.chosen, nav);
  return 'missing';
}

/** Where the page is now, compared with the step that was planned. */
function moved(snap: DomSnapshot, spec: StepSpec, stepId: string): 'check' | 'page_moved' | null {
  const kind = pageKindOf(snap, spec);
  if (kind === 'check') return 'check';
  return kind !== 'form_step' || spec.stepId(snap) !== stepId ? 'page_moved' : null;
}

/**
 * Fills the planned fields that are empty, with the values the server returned for the plan's keys.
 * Synchronous from start to end: a press fills one step and returns (D4).
 */
export function fillStep(
  driver: StepDriver,
  spec: StepSpec,
  plan: Extract<StepPlan, { ok: true }>,
  values: ReadonlyMap<string, StepValue>,
): StepResult {
  const never = plan.yours.filter((y) => y.why === 'never').length;
  const counts: StepCounts = {
    filled: 0,
    hadSomething: 0,
    yours: plan.yours.length - never,
    never,
  };
  const filledKeys: string[] = [];
  const done = (status: StepResult['status']): StepResult => ({ status, counts, filledKeys });
  const first = driver.snapshot();
  const start = moved(first, spec, plan.stepId);
  if (start !== null) return done(start);
  const fields = new Map(readStep(first).map((f) => [f.id, f]));
  for (const ask of plan.asks) {
    const field = fields.get(ask.fieldId);
    const value = values.get(ask.key);
    // Checked again at the write: a field that turned into a never-fill one is left alone.
    if (field === undefined || value === undefined || isNever(field)) {
      counts.yours += 1;
      continue;
    }
    const outcome = write(driver, field, ask, value, spec.navMarkers ?? []);
    if (outcome === 'filled') {
      counts.filled += 1;
      filledKeys.push(ask.key);
    } else if (outcome === 'had_something') counts.hadSomething += 1;
    else counts.yours += 1;
    const now = moved(driver.snapshot(), spec, plan.stepId);
    if (now !== null) return done(now);
  }
  return done('filled');
}
