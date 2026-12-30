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
 * an employer or a job.
 */
import { z } from 'zod';
import { ashby, greenhouse, lever } from '../../packages/ats-adapters/src/index.js';
import type { AtsAdapter, JsonFetcher } from '../../packages/ats-core/src/adapter.js';
import type { DomSnapshot, SnapshotControl } from '../../packages/ats-core/src/dom/snapshot.js';
import type { FormField, FormSchema } from '../../packages/ats-core/src/form/schema.js';
import { SYSTEMS, hasForm, readForm, type CensusDeps, type CensusSystem } from './census.js';

const ADAPTERS: Readonly<Record<CensusSystem, AtsAdapter>> = { greenhouse, lever, ashby };

/** A sample large enough to see the common field kinds, small enough to run in minutes per system. */
export const DEFAULT_READ_PER_SYSTEM = 50;
const MAX_LABEL = 200;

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
    /** Forms read with the adapter's parser: the base of everything below. */
    forms: Count,
    /** Forms with no unknown field kind and no required question missed. */
    readWhole: Count,
    /** Forms that could be compared with the system's own list of questions. */
    compared: Count,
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
}

const emptyReading = (): SystemReading => ({
  sampled: 0,
  refusedHost: 0,
  skippedRobots: 0,
  failed: 0,
  noForm: 0,
  interactiveCheck: 0,
  forms: 0,
  readWhole: 0,
  compared: 0,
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

async function postingData(
  system: CensusSystem,
  url: URL,
  http: JsonFetcher,
): Promise<FormSchema | null> {
  const adapter = ADAPTERS[system];
  const match = adapter.detect(url);
  if (match === null) return null;
  return adapter.fetchSchema(match, http).catch(() => null);
}

/** Reads one parsed form into the system's tally. */
function addForm(
  t: SystemReading,
  snap: DomSnapshot,
  parsed: FormSchema,
  posting: FormSchema | null,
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
  for (const m of missed) bump(t.missedRequired, m === '' ? '(no label)' : m);
  if (unknown.length === 0 && missed.size === 0) t.readWhole += 1;
}

async function readOne(
  system: CensusSystem,
  raw: string,
  t: SystemReading,
  deps: ReaderDeps,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    t.failed += 1;
    return 'failed';
  }
  if (!deps.policy.allows(system, url)) {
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
  const http: JsonFetcher = async (target) => {
    const api = new URL(target);
    if (!(await deps.robots.isAllowed(api))) throw new Error('robots refused the posting data');
    return deps.limiter.run(api.host, () => deps.http(target));
  };
  let parsed: FormSchema;
  try {
    parsed = ADAPTERS[system].parseForm(snap);
  } catch {
    t.failed += 1;
    return 'failed';
  }
  if (parsed.fields.length === 0) {
    t.noForm += 1;
    return 'no_form';
  }
  addForm(t, snap, parsed, await postingData(system, url, http));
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
    for (const raw of postings[system]) {
      t.sampled += 1;
      const outcome = await readOne(system, raw, t, deps);
      deps.progress?.(system, outcome);
    }
    systems[system] = t;
  }
  return ReaderReport.parse({ version: 1, generatedOn: deps.today, systems });
}
