/**
 * T-990: check the form reader against real application forms, without sending anything (CO-6).
 *
 * It keeps every rule of the census (T-958): the only page it is given is a `ReadOnlyPage`, whose
 * whole surface is `open`; a page with an interactive bot check or a sign-in wall is counted and
 * left; robots.txt first; one request at a time per host. What it adds is that each form is read with
 * the same adapter parser the extension and the runner use (`parseForm` over the DOM snapshot), and,
 * where the system publishes its questions (Greenhouse), compared with them.
 *
 * The report holds counts, field kinds and question labels only: never an answer, a value, a URL,
 * an employer or a job. Employers write their own name into questions, so a label is named only when
 * two or more employers' forms carried it.
 */
import { z } from 'zod';
import { ashby, greenhouse, lever } from '../../packages/ats-adapters/src/index.js';
import type { AtsAdapter, JsonFetcher } from '../../packages/ats-core/src/adapter.js';
import type { DomSnapshot, SnapshotControl } from '../../packages/ats-core/src/dom/snapshot.js';
import type { FormField, FormSchema } from '../../packages/ats-core/src/form/schema.js';
import {
  SYSTEMS,
  hasForm,
  readForm,
  type CensusDeps,
  type CensusPolicy,
  type CensusSystem,
} from './census.js';
import { readingRefuses } from './reading.js';

const ADAPTERS: Readonly<Record<CensusSystem, AtsAdapter>> = { greenhouse, lever, ashby };

/** A sample large enough to see the common field kinds, small enough to run in minutes per system. */
export const DEFAULT_READ_PER_SYSTEM = 50;
const MAX_LABEL = 200;
const SINGLE_EMPLOYER = '(single employer)';

/** Controls a person never answers in a form, and the bot check's own fields. */
const SKIPPED_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password']);
const CHECK_NAME = /captcha|turnstile|security_code|security-code/iu;

const Count = z.int().min(0);
const Counts = z.record(z.string(), Count);

export const SystemReading = z
  .object({
    sampled: Count,
    refusedHost: Count,
    skippedRobots: Count,
    failed: Count,
    noForm: Count,
    /** An interactive bot check or a sign-in wall: counted and left, never read or waited out. */
    interactiveCheck: Count,
    /** Pages with a form: the base of everything below. */
    forms: Count,
    /** Forms the parser could not read at all (it threw, or found no field). Never read whole. */
    unread: Count,
    /** Forms with no unknown field kind and no required question missed. */
    readWhole: Count,
    /** Forms that could be compared with the system's own list of questions. */
    compared: Count,
    /** The system's list was asked for and not had: robots.txt or the host list said no. */
    compareRefused: Count,
    /** The same, for any other reason (network, status, unreadable answer). */
    compareFailed: Count,
    /** Required questions the reader did not find, by label. */
    missedRequired: Counts,
    /** Controls the reader cannot fill, by kind (`input:range`). */
    unknownKinds: Counts,
  })
  .strict();
export type SystemReading = z.infer<typeof SystemReading>;

export const ReaderReport = z
  .object({
    version: z.literal(1),
    generatedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    systems: z.record(z.enum(SYSTEMS), SystemReading),
  })
  .strict();
export type ReaderReport = z.infer<typeof ReaderReport>;

export interface ReaderDeps extends CensusDeps {
  /** GET for the system's public posting data; robots.txt and the host limiter are applied here. */
  readonly http: JsonFetcher;
  /** Where posting data may be asked for. */
  readonly dataPolicy: CensusPolicy;
  /** Told the labels the report withholds, so an operator can see them. Never written to the report. */
  readonly withheld?: (system: CensusSystem, label: string) => void;
}

const emptyReading = (): SystemReading => ({
  sampled: 0,
  refusedHost: 0,
  skippedRobots: 0,
  failed: 0,
  noForm: 0,
  interactiveCheck: 0,
  forms: 0,
  unread: 0,
  readWhole: 0,
  compared: 0,
  compareRefused: 0,
  compareFailed: 0,
  missedRequired: {},
  unknownKinds: {},
});

const bump = (into: Record<string, number>, key: string): void => {
  into[key] = (into[key] ?? 0) + 1;
};

const label = (text: string): string => text.replace(/\s+/gu, ' ').trim().slice(0, MAX_LABEL);
const comparable = (text: string): string =>
  label(text)
    .toLowerCase()
    .replace(/[\s*:]+$/u, '');

/** Every selector a field of the parsed form points at. */
const covered = (schema: FormSchema): Set<string> =>
  new Set(
    schema.fields.flatMap((f) =>
      f.locator ? [f.locator.selector, ...Object.values(f.locator.options ?? {})] : [],
    ),
  );

const answerable = (c: SnapshotControl): boolean =>
  c.visible && !SKIPPED_TYPES.has(c.type) && !CHECK_NAME.test(c.name);

const kindOf = (c: SnapshotControl): string => `${c.tag}:${c.type}`;

/** The controls the reader cannot fill: an unsupported field, or a visible control in no field. */
function unfillable(snap: DomSnapshot, schema: FormSchema): SnapshotControl[] {
  const inSchema = covered(schema);
  const unsupported = new Set(
    schema.fields
      .filter((f) => f.family === 'unsupported')
      .flatMap((f) => (f.locator ? [f.locator.selector] : [])),
  );
  const applicationForms = new Set(
    snap.controls.filter((c) => inSchema.has(c.selector)).map((c) => c.formId),
  );
  return snap.controls.filter(
    (c) =>
      unsupported.has(c.selector) ||
      (answerable(c) && applicationForms.has(c.formId) && !inSchema.has(c.selector)),
  );
}

/** Required questions in the system's own data that the parsed form has neither by name nor label. */
function missingFrom(posting: FormSchema, parsed: FormSchema): FormField[] {
  const keys = new Set(parsed.fields.map((f) => f.key));
  const labels = new Set(parsed.fields.map((f) => comparable(f.label)));
  return posting.fields.filter(
    (f) => f.required && !keys.has(f.key) && !labels.has(comparable(f.label)),
  );
}

/** The system's own list of questions, when it publishes one, and why it was not had otherwise. */
async function postingData(
  system: CensusSystem,
  url: URL,
  deps: ReaderDeps,
  t: SystemReading,
): Promise<FormSchema | null> {
  const adapter = ADAPTERS[system];
  const match = adapter.detect(url);
  if (match === null) return null;
  const request = { asked: false, refused: false };
  const http: JsonFetcher = async (target) => {
    request.asked = true;
    const api = new URL(target);
    const allowed = readingRefuses(api.hostname) === null && deps.dataPolicy.allows(system, api);
    if (!allowed || !(await deps.robots.isAllowed(api))) {
      request.refused = true;
      throw new Error('the posting data address is not allowed');
    }
    return deps.limiter.run(api.host, () => deps.http(target));
  };
  const schema = await adapter.fetchSchema(match, http).catch(() => null);
  if (schema === null && request.asked) {
    if (request.refused) t.compareRefused += 1;
    else t.compareFailed += 1;
  }
  return schema;
}

/** Required questions missed, per label, with the employers whose forms missed them. */
type Missed = Map<string, string[]>;

function parse(system: CensusSystem, snap: DomSnapshot): FormSchema | null {
  try {
    const parsed = ADAPTERS[system].parseForm(snap);
    return parsed.fields.length === 0 ? null : parsed;
  } catch {
    return null;
  }
}

/** A form the parser could not read: counted, never whole, with the kinds of what is on it. */
function addUnread(t: SystemReading, snap: DomSnapshot): void {
  t.forms += 1;
  t.unread += 1;
  for (const c of snap.controls.filter(answerable)) bump(t.unknownKinds, kindOf(c));
}

/** Reads one parsed form into the system's tally. */
function addForm(
  t: SystemReading,
  snap: DomSnapshot,
  parsed: FormSchema,
  posting: FormSchema | null,
  missedBy: { readonly missed: Missed; readonly employer: string },
): void {
  t.forms += 1;
  const unknown = unfillable(snap, parsed);
  for (const c of unknown) bump(t.unknownKinds, kindOf(c));
  const missed = new Set(
    unknown.filter((c) => c.required).map((c) => label(c.groupLabel || c.label)),
  );
  if (posting !== null) {
    t.compared += 1;
    for (const f of missingFrom(posting, parsed)) missed.add(label(f.label));
  }
  for (const m of missed) {
    const key = m === '' ? '(no label)' : m;
    missedBy.missed.set(key, [...(missedBy.missed.get(key) ?? []), missedBy.employer]);
  }
  if (unknown.length === 0 && missed.size === 0) t.readWhole += 1;
}

/** A label carried by one employer only may hold its name: it is counted, not named. */
function nameLabels(
  system: CensusSystem,
  t: SystemReading,
  missed: Missed,
  deps: ReaderDeps,
): void {
  for (const [text, employers] of missed) {
    const named = new Set(employers).size > 1;
    if (!named) deps.withheld?.(system, text);
    const key = named ? text : SINGLE_EMPLOYER;
    t.missedRequired[key] = (t.missedRequired[key] ?? 0) + employers.length;
  }
}

async function readOne(
  system: CensusSystem,
  raw: string,
  t: SystemReading,
  missed: Missed,
  deps: ReaderDeps,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    t.failed += 1;
    return 'failed';
  }
  // W2's condition 1 of T-754: a host whose system's reading note is not `read` is never opened,
  // whatever policy the caller passed.
  if (readingRefuses(url.hostname) !== null || !deps.policy.allows(system, url)) {
    t.refusedHost += 1;
    return 'refused_host';
  }
  if (!(await deps.robots.isAllowed(url))) {
    t.skippedRobots += 1;
    return 'skipped_robots';
  }
  const snap = await deps.limiter.run(url.host, () =>
    deps.page.open(url.href, system).catch(() => null),
  );
  if (snap === null) {
    t.failed += 1;
    return 'failed';
  }
  // Before anything reads the form: a page that wants a person is left as it is.
  if (readForm(snap).check === 'interactive') {
    t.interactiveCheck += 1;
    return 'interactive_check';
  }
  if (!hasForm(snap)) {
    t.noForm += 1;
    return 'no_form';
  }
  const parsed = parse(system, snap);
  if (parsed === null) {
    addUnread(t, snap);
    return 'unread';
  }
  const employer = ADAPTERS[system].detect(url)?.board ?? url.pathname.split('/')[1] ?? '';
  addForm(t, snap, parsed, await postingData(system, url, deps, t), {
    missed,
    employer: employer.toLowerCase(),
  });
  return 'read';
}

/** Reads the given postings per system and returns the report. */
export async function runReader(
  postings: Readonly<Record<CensusSystem, readonly string[]>>,
  deps: ReaderDeps,
): Promise<ReaderReport> {
  const systems: Partial<Record<CensusSystem, SystemReading>> = {};
  for (const system of SYSTEMS) {
    const t = emptyReading();
    const missed: Missed = new Map();
    for (const raw of postings[system]) {
      t.sampled += 1;
      const outcome = await readOne(system, raw, t, missed, deps);
      deps.progress?.(system, outcome);
    }
    nameLabels(system, t, missed, deps);
    systems[system] = t;
  }
  return ReaderReport.parse({ version: 1, generatedOn: deps.today, systems });
}
