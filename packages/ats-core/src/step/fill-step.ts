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
import {
  isOutsideEnglishLetters,
  isSensitiveWords,
  looksEnglish,
  neverFillClass,
} from './never-fill.js';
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
  /**
   * What the field was when it was planned: kind, names, labels and choices. Compared with the page
   * directly before every write, so a value never lands in a field that took this one's place. It
   * stays in the browser; only `key` is ever sent.
   */
  readonly facts: string;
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

/** The labels of a field's choices: a consent or a sensitive question can hide in them. */
const choiceLabels = (field: StepField): string[] => field.choices.map((c) => c.label);

const isNever = (field: StepField): boolean =>
  neverFillClass({ ...field, id: field.htmlId }, choiceLabels(field)) !== null;

const isSensitive = (field: StepField): boolean =>
  isSensitiveWords({ ...field, id: field.htmlId }, choiceLabels(field));

/** Everything the page says about a field, as one text. Two fields with the same text are the same. */
export function factsOf(field: StepField): string {
  return JSON.stringify([
    field.id,
    field.family,
    field.label,
    field.groupLabel,
    field.name,
    field.htmlId,
    field.autocomplete,
    field.type,
    field.choices.map((c) => [c.selector, c.label]),
  ]);
}

export interface StepPlace {
  /** The page's own address, read by the script itself. */
  readonly href: string;
  readonly pinned: StepTenant;
}

/**
 * A question the adapter's table does not know, answered from what the person saved. The patterns
 * that screen a field are English and cannot screen a consent in another language, and a checkbox
 * that stands alone is most often a consent: both are the person's (Security's review of part 1).
 */
function savedWay(field: StepField, saved: SavedQuestions): StepAsk | 'unknown' {
  if (field.family === 'checkbox') return 'unknown';
  const texts = [field.label, field.groupLabel, ...choiceLabels(field)].filter((t) => t !== '');
  if (!looksEnglish(field.label) || texts.some(isOutsideEnglishLetters)) return 'unknown';
  const question = saved.keyOf(field);
  return saved.keys.has(question)
    ? { fieldId: field.id, key: question, facts: factsOf(field) }
    : 'unknown';
}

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
  // A sensitive question, by the table or by its own words, is filled only from the one list of D10.
  const sensitive = known?.sensitive === true || isSensitive(field);
  if (sensitive && (known === null || !STEP_S3_KEYS.includes(known.key))) return 'sensitive';
  if (known === null) return savedWay(field, saved);
  return {
    fieldId: field.id,
    key: known.key,
    facts: factsOf(field),
    ...(known.vocabulary === undefined ? {} : { vocabulary: known.vocabulary }),
  };
}

/** Where the script is, told before the page is read: the address first, then account fields. */
function refusedBeforeReading(
  driver: StepDriver,
  spec: StepSpec,
  at: StepPlace,
): StepRefusal | null {
  if (!atPinnedPlace(at.href, spec, at.pinned)) return 'wrong_place';
  return driver.hasAccountField() ? 'account' : null;
}

/**
 * What to ask the server for on this step. The address is checked first, then password and code
 * fields, and only then is the page read (D8, D12). Nothing is planned on a page that is not a
 * recognised form step at the pinned tenant.
 */
export function planStep(
  driver: StepDriver,
  spec: StepSpec,
  at: StepPlace,
  saved: SavedQuestions,
): StepPlan {
  const early = refusedBeforeReading(driver, spec, at);
  if (early !== null) return { ok: false, reason: early };
  const snap = driver.snapshot();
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
  /** Our own keys that were typed in, also when only some choices of one were pressed. */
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

/** Where the page is now, compared with the step that was planned. */
function moved(snap: DomSnapshot, spec: StepSpec, stepId: string): 'check' | 'page_moved' | null {
  const kind = pageKindOf(snap, spec);
  if (kind === 'check') return 'check';
  return kind !== 'form_step' || spec.stepId(snap) !== stepId ? 'page_moved' : null;
}

/**
 * The planned field as it stands on the newest page, or null when it is gone, is no longer what was
 * planned, or now reads as a never-fill or sensitive field. Null means: leave it to the person.
 */
function fieldNow(snap: DomSnapshot, ask: StepAsk): StepField | null {
  const field = readStep(snap).find((f) => f.id === ask.fieldId);
  if (field === undefined || factsOf(field) !== ask.facts || isNever(field)) return null;
  return isSensitive(field) && !STEP_S3_KEYS.includes(ask.key) ? null : field;
}

interface Run {
  readonly driver: StepDriver;
  readonly spec: StepSpec;
  readonly stepId: string;
  /** The newest reading of the page; replaced after every write. */
  snap: DomSnapshot;
  /** Set when the page moved on or showed a check: the fill ends there. */
  ended: 'check' | 'page_moved' | null;
}

/** Reads the page again after a write, as D4 asks, and notes whether the fill has to end. */
function look(run: Run): void {
  run.snap = run.driver.snapshot();
  run.ended = moved(run.snap, run.spec, run.stepId);
}

/** Presses the choices one at a time, reading the page and checking the field again in between. */
function writeChoices(
  run: Run,
  ask: StepAsk,
  field: StepField,
  chosen: readonly string[],
): WriteOutcome {
  const nav = run.spec.navMarkers ?? [];
  const members = field.choices.map((c) => c.selector);
  const targets = chosen.map((v) => targetsFor(field, ask, v));
  if (targets.some((t) => t.length !== 1)) return 'option_missing';
  const all = targets.flat();
  const refusal = run.driver.choiceRefusal(members, all, nav);
  if (refusal !== null) return refusal;
  const pressed: string[] = [];
  for (const target of all) {
    const outcome = run.driver.pressOne(members, target, pressed, nav);
    if (outcome !== 'filled') break;
    pressed.push(target);
    look(run);
    if (run.ended !== null || fieldNow(run.snap, ask) === null) break;
  }
  // A choice that was pressed is reported, also when a later one of the same field was not.
  return pressed.length > 0 ? 'filled' : 'missing';
}

function write(run: Run, ask: StepAsk, field: StepField, value: StepValue): WriteOutcome {
  const { driver } = run;
  const textual = field.family === 'text' || field.family === 'long_text';
  let outcome: WriteOutcome = 'missing';
  if (value.kind === 'text' && textual) outcome = driver.typeIfEmpty(field.id, value.text);
  else if (value.kind === 'file' && field.family === 'file')
    outcome = driver.attachIfEmpty(field.id, value.file);
  else if (value.kind === 'choice' && field.family === 'select') {
    const label = selectLabel(field, ask, value.choice);
    outcome = label === null ? 'option_missing' : driver.selectIfEmpty(field.id, label);
  } else if (value.kind === 'choice' && (field.family === 'radio' || field.family === 'checkbox'))
    return writeChoices(run, ask, field, [value.choice]);
  else if (value.kind === 'choices' && field.family === 'checkboxes')
    return writeChoices(run, ask, field, value.chosen);
  if (outcome === 'filled') look(run);
  return outcome;
}

/**
 * Fills the planned fields that are empty, with the values the server returned for the plan's keys.
 * Synchronous from start to end: a press fills one step and returns (D4). The address and account
 * fields are checked again first, because the page can change while the server answers. Directly
 * before every write the field is taken from the newest reading of the page and compared with what
 * was planned; a field that is gone or different is left to the person.
 */
export function fillStep(
  driver: StepDriver,
  spec: StepSpec,
  at: StepPlace,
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
  const early = refusedBeforeReading(driver, spec, at);
  if (early !== null) return done(early);
  const first = driver.snapshot();
  const run: Run = { driver, spec, stepId: plan.stepId, snap: first, ended: null };
  run.ended = moved(first, spec, plan.stepId);
  for (const ask of plan.asks) {
    if (run.ended !== null) break;
    const field = fieldNow(run.snap, ask);
    const value = values.get(ask.key);
    if (field === null || value === undefined) {
      counts.yours += 1;
      continue;
    }
    const outcome = write(run, ask, field, value);
    if (outcome === 'filled') {
      counts.filled += 1;
      filledKeys.push(ask.key);
    } else if (outcome === 'had_something') counts.hadSomething += 1;
    else counts.yours += 1;
  }
  return done(run.ended ?? 'filled');
}
