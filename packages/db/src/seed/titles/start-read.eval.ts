/**
 * The labelled-message eval of T-866 (docs/design/T-866.md section 4), for the rules alone: the
 * start page reader over `fixtures/start/messages*.json`, scored fact by fact. Pure and offline.
 *
 * `messages.held-out.json` is never tuned on: the caller gets numbers for it and no message text.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EMPTY_START_STATE,
  applyReadChanges,
  buildLexicon,
  readByRules,
  screenStartText,
  setFact,
  type PlaceRow,
  type ReadResult,
  type StartLexicon,
  type TitleRow,
} from '@autopilot/core';
import type { StartFacts, StartState } from '@autopilot/contracts';
import { normalizeTitle } from './normalize.js';
import { buildOverlay } from './overlay.js';

const FIXTURES = fileURLToPath(new URL('../../../../../fixtures/start/', import.meta.url));

interface Labels {
  readonly titles?: readonly (string | readonly string[])[];
  readonly places?: readonly string[];
  readonly states?: readonly string[];
  readonly modes?: readonly string[];
  readonly level?: string;
  readonly lowestPay?: { readonly amount: number; readonly period: 'year' | 'hour' };
  readonly workType?: readonly string[];
  readonly needsSponsorship?: boolean;
  readonly usPerson?: boolean;
  readonly clearance?: string;
}

interface Entry {
  readonly kind: string;
  readonly family?: string;
  readonly text: string;
  readonly before?: Labels;
  readonly open?: string;
  readonly ask?: 'titles' | 'where';
  readonly after: Labels;
}

interface File {
  readonly extraTitles?: readonly string[];
  readonly extraAliases?: readonly (readonly [string, string])[];
  readonly entries: readonly Entry[];
}

const load = (name: string): File => JSON.parse(readFileSync(`${FIXTURES}${name}`, 'utf8')) as File;

/** A stable uuid for a name (two 32-bit hashes), so the lexicon rows have real ids. */
function uuidFor(name: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (const ch of name) {
    a = Math.imul(a ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    b = Math.imul(b + ch.charCodeAt(0), 0x85ebca6b) >>> 0;
  }
  const hex = (n: number): string => n.toString(16).padStart(8, '0');
  return `${hex(a)}-0000-4000-8000-0000${hex(b)}`;
}

interface EvalSetup {
  readonly lex: StartLexicon;
  readonly titleName: ReadonlyMap<string, string>;
  readonly placeKey: ReadonlyMap<string, string>;
  readonly titleId: ReadonlyMap<string, string>;
  readonly placeIdOf: ReadonlyMap<string, string>;
}

function buildSetup(
  extraTitles: readonly string[],
  extraAliases: readonly (readonly [string, string])[] = [],
): EvalSetup {
  const rows: TitleRow[] = [];
  for (const t of buildOverlay()) {
    rows.push({
      id: uuidFor(`t:${t.title.toLowerCase()}`),
      title: t.title,
      canonicalTitle: t.source === 'overlay-alias' ? (t.synonyms[0] ?? null) : null,
    });
  }
  for (const t of extraTitles) rows.push({ id: uuidFor(`t:${t.toLowerCase()}`), title: t });
  for (const [alias, canonical] of extraAliases) {
    rows.push({ id: uuidFor(`t:${alias.toLowerCase()}`), title: alias, canonicalTitle: canonical });
  }
  const places = JSON.parse(readFileSync(`${FIXTURES}places.json`, 'utf8')) as {
    places: [string, string, number][];
  };
  const placeRows: PlaceRow[] = places.places.map(([name, region, population]) => ({
    id: uuidFor(`p:${region}/${name}`),
    name,
    asciiName: name,
    region,
    country: 'US',
    population,
  }));
  const lex = buildLexicon(rows, placeRows, { normalize: normalizeTitle });
  return {
    lex,
    titleName: new Map(rows.map((r) => [r.id, r.title])),
    titleId: new Map(rows.map((r) => [r.title.toLowerCase(), r.id])),
    placeKey: new Map(placeRows.map((p) => [p.id, `${p.region ?? ''}/${p.name.toLowerCase()}`])),
    placeIdOf: new Map(placeRows.map((p) => [`${p.region ?? ''}/${p.name.toLowerCase()}`, p.id])),
  };
}

type Atom = { readonly any: readonly string[]; readonly reads: string };

const atomOf = (...any: string[]): Atom => ({ any, reads: any[0] ?? '' });

/** The facts of a label, as atoms. A title that may be any of several is one atom. */
function labelAtoms(l: Labels): Atom[] {
  const out: Atom[] = [];
  for (const t of l.titles ?? []) {
    const names = typeof t === 'string' ? [t] : t;
    out.push(atomOf(...names.map((n) => `title:${n}`)));
  }
  for (const p of l.places ?? []) out.push(atomOf(`place:${p}`));
  for (const s of l.states ?? []) out.push(atomOf(`state:${s}`));
  for (const m of l.modes ?? []) out.push(atomOf(`mode:${m}`));
  if (l.level !== undefined) out.push(atomOf(`level:${l.level}`));
  if (l.lowestPay) out.push(atomOf(`pay:${l.lowestPay.amount}/${l.lowestPay.period}`));
  for (const w of l.workType ?? []) out.push(atomOf(`type:${w}`));
  if (l.needsSponsorship !== undefined) out.push(atomOf(`sponsor:${l.needsSponsorship}`));
  if (l.usPerson !== undefined) out.push(atomOf(`usperson:${l.usPerson}`));
  if (l.clearance !== undefined) out.push(atomOf(`clearance:${l.clearance}`));
  return out;
}

function factAtoms(f: StartFacts, setup: EvalSetup): string[] {
  const out: string[] = [];
  for (const id of f.titles?.value ?? []) out.push(`title:${setup.titleName.get(id) ?? id}`);
  for (const p of f.where?.value.places ?? [])
    out.push(`place:${setup.placeKey.get(p.placeId) ?? p.placeId}`);
  for (const s of f.where?.value.states ?? []) out.push(`state:${s}`);
  for (const m of f.where?.value.modes ?? []) out.push(`mode:${m}`);
  if (f.level) out.push(`level:${f.level.value}`);
  if (f.lowestPay) out.push(`pay:${f.lowestPay.value.amount}/${f.lowestPay.value.period}`);
  for (const w of f.workType?.value ?? []) out.push(`type:${w}`);
  if (f.needsSponsorship) out.push(`sponsor:${String(f.needsSponsorship.value)}`);
  if (f.usPerson) out.push(`usperson:${String(f.usPerson.value)}`);
  if (f.clearance) out.push(`clearance:${f.clearance.value}`);
  return out;
}

const said = { origin: 'said', confirmed: false } as const;

function stateFor(
  before: Labels | undefined,
  open: string | undefined,
  setup: EvalSetup,
): StartState {
  let s: StartState = { ...EMPTY_START_STATE, asked: open ? [open as never] : [] };
  if (!before) return s;
  const titles = (before.titles ?? []).map(
    (t) => setup.titleId.get((typeof t === 'string' ? t : (t[0] ?? '')).toLowerCase()) ?? '',
  );
  if (titles.length > 0) s = setFact(s, 'titles', { ...said, value: titles });
  const places = (before.places ?? []).map((p) => ({
    placeId: setup.placeIdOf.get(p) ?? '',
    radiusKm: 50 as const,
  }));
  const modes = (before.modes ?? []) as ('remote' | 'hybrid' | 'onsite')[];
  if (modes.length > 0 || places.length > 0) {
    s = setFact(s, 'where', {
      ...said,
      value: {
        modes: modes.length > 0 ? modes : ['hybrid', 'onsite'],
        places,
        states: (before.states ?? []) as never,
      },
    });
  }
  if (before.lowestPay)
    s = setFact(s, 'lowestPay', { ...said, value: { ...before.lowestPay, currency: 'USD' } });
  return s;
}

export interface Tally {
  messages: number;
  returned: number;
  right: number;
  labels: number;
  found: number;
  foundAsChoice: number;
  reversed: number;
  withTitle: number;
  askedInstead: number;
  mayNeedModel: number;
  askLabels: number;
  askFound: number;
  /** Per kind of fact (title, place, mode, pay...): returned, right, labelled, found. */
  byFact: Record<string, [number, number, number, number]>;
  /** Texts that did not score perfectly, only kept for the tuned set. */
  misses: string[];
}

const emptyTally = (): Tally => ({
  messages: 0,
  returned: 0,
  right: 0,
  labels: 0,
  found: 0,
  foundAsChoice: 0,
  reversed: 0,
  withTitle: 0,
  askedInstead: 0,
  mayNeedModel: 0,
  askLabels: 0,
  askFound: 0,
  byFact: {},
  misses: [],
});

const ELIG = ['sponsor', 'usperson', 'clearance'];
const WORKISH = /^[a-z]{4,}$/u;

interface Compared {
  readonly returned: string[];
  readonly rightOnes: string[];
  readonly labels: Atom[];
  readonly found: number;
  readonly foundChoice: number;
  readonly reversed: number;
}

function compare(
  e: Entry,
  setup: EvalSetup,
  before: StartState,
  result: ReadResult,
  after: StartState,
): Compared {
  const was = new Set(factAtoms(before.facts, setup));
  const labelsAfter = labelAtoms(e.after);
  const labelsBefore = new Set(labelAtoms(e.before ?? {}).map((a) => a.reads));
  const labels = labelsAfter.filter(
    (a) => !a.any.some((x) => was.has(x)) && !labelsBefore.has(a.reads),
  );
  const scoreModes = e.after.modes !== undefined;
  const returned = factAtoms(after.facts, setup)
    .filter((a) => !was.has(a))
    .filter((a) => scoreModes || !a.startsWith('mode:'));
  const rightOnes = returned.filter((r) => labelsAfter.some((l) => l.any.includes(r)));
  const choicePlaces = new Set(
    result.choices.flatMap((c) => c.options.map((o) => setup.placeKey.get(o.id) ?? '')),
  );
  const isFound = (l: Atom): boolean => returned.some((r) => l.any.includes(r));
  const inChoice = (l: Atom): boolean =>
    l.any.some((x) => x.startsWith('place:') && choicePlaces.has(x.slice(6)));
  const reversed = returned.filter((r) => {
    const [kind] = r.split(':');
    return (
      ELIG.includes(kind ?? '') &&
      labelsAfter.some((l) => l.reads.startsWith(`${kind}:`) && !l.any.includes(r))
    );
  }).length;
  return {
    returned,
    rightOnes,
    labels,
    found: labels.filter(isFound).length,
    foundChoice: labels.filter((l) => !isFound(l) && inChoice(l)).length,
    reversed,
  };
}

function bumpFacts(t: Tally, c: Compared): void {
  const bump = (atom: string, i: number): void => {
    const row = (t.byFact[atom.split(':')[0] ?? ''] ??= [0, 0, 0, 0]);
    row[i] = (row[i] ?? 0) + 1;
  };
  for (const r of c.returned) {
    bump(r, 0);
    if (c.rightOnes.includes(r)) bump(r, 1);
  }
  for (const l of c.labels) {
    bump(l.reads, 2);
    if (c.returned.some((r) => l.any.includes(r))) bump(l.reads, 3);
  }
}

function scoreEntry(e: Entry, setup: EvalSetup, t: Tally, keepMisses: boolean): void {
  const before = stateFor(e.before, e.open, setup);
  const result = readByRules(screenStartText(e.text).text, setup.lex, before);
  const after = applyReadChanges(before, result.changes);
  const c = compare(e, setup, before, result, after);
  bumpFacts(t, c);
  t.messages++;
  t.returned += c.returned.length;
  t.right += c.rightOnes.length;
  t.labels += c.labels.length;
  t.found += c.found;
  t.foundAsChoice += c.foundChoice;
  t.reversed += c.reversed;
  if (e.after.titles?.length) {
    t.withTitle++;
    if (result.choices.length > 0) t.askedInstead++;
  }
  if (e.ask === 'where') {
    t.askLabels++;
    if (result.choices.some((x) => x.fact === 'where')) t.askFound++;
  }
  const titleFound = factAtoms(after.facts, setup).some((a) => a.startsWith('title:'));
  const leftover = result.unread.some((u) => WORKISH.test(u.word.toLowerCase()));
  if (!titleFound && result.choices.length === 0 && leftover) t.mayNeedModel++;
  const perfect =
    c.rightOnes.length === c.returned.length && c.found + c.foundChoice >= c.labels.length;
  if (keepMisses && !perfect) t.misses.push(e.text);
}

export interface Report {
  readonly right: number;
  readonly found: number;
  readonly foundAsFact: number;
  readonly reversed: number;
  readonly askedInstead: number;
  readonly noModel: number;
  readonly messages: number;
}

const ratio = (a: number, b: number): number => (b === 0 ? 1 : a / b);

export function report(t: Tally): Report {
  return {
    right: ratio(t.right, t.returned),
    found: ratio(t.found + t.foundAsChoice, t.labels),
    foundAsFact: ratio(t.found, t.labels),
    reversed: t.reversed,
    askedInstead: ratio(t.askedInstead, t.withTitle),
    noModel: 1 - ratio(t.mayNeedModel, t.messages),
    messages: t.messages,
  };
}

export function runEval(): {
  tuned: Tally;
  heldOut: Tally;
  perKind: Map<string, Tally>;
  heldPerKind: Map<string, Tally>;
} {
  const tunedFile = load('messages.json');
  const heldFile = load('messages.held-out.json');
  const setup = buildSetup(
    [...(tunedFile.extraTitles ?? []), ...(heldFile.extraTitles ?? [])],
    [...(tunedFile.extraAliases ?? []), ...(heldFile.extraAliases ?? [])],
  );
  const tuned = emptyTally();
  const heldOut = emptyTally();
  const perKind = new Map<string, Tally>();
  const heldPerKind = new Map<string, Tally>();
  for (const e of tunedFile.entries) {
    scoreEntry(e, setup, tuned, true);
    const k = perKind.get(e.kind) ?? emptyTally();
    scoreEntry(e, setup, k, true);
    perKind.set(e.kind, k);
  }
  for (const e of heldFile.entries) {
    scoreEntry(e, setup, heldOut, false);
    const k = heldPerKind.get(e.kind) ?? emptyTally();
    scoreEntry(e, setup, k, false);
    heldPerKind.set(e.kind, k);
  }
  return { tuned, heldOut, perKind, heldPerKind };
}

const ELIGIBILITY_ATOM = /^(?:sponsor|usperson|clearance|pay):/u;

/** Hand-written eligibility and pay sentences (not from gen_messages.py): the facts that are wrong. */
export function runAdversarial(name = 'eligibility'): { rows: number; wrong: string[] } {
  const file = JSON.parse(readFileSync(`${FIXTURES}${name}.adversarial.json`, 'utf8')) as {
    rows: { text: string; facts: string[] }[];
  };
  const setup = buildSetup([]);
  const wrong: string[] = [];
  for (const row of file.rows) {
    const before = stateFor({}, undefined, setup);
    const result = readByRules(screenStartText(row.text).text, setup.lex, before);
    const got = factAtoms(applyReadChanges(before, result.changes).facts, setup)
      .filter((a) => ELIGIBILITY_ATOM.test(a))
      .sort();
    if (got.join() !== [...row.facts].sort().join()) wrong.push(`${row.text} => ${got.join()}`);
  }
  return { rows: file.rows.length, wrong };
}
