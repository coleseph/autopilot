/**
 * The words of an answer and the question that goes with it (T-865 D8, T-864 section 4). Both are
 * worked out here, on the server, from the same counts that gave the numbers, so a sentence cannot
 * say one number while the page shows another. Every sentence is a template of `@autopilot/core`.
 */
import {
  DEPEND_FACTS,
  stageOf,
  StartFactValues,
  yearlyPay,
  type DependFact,
  type FactSet,
  type QuestionFact,
  type StartCounts,
  type StartLine,
  type StartNext,
  type StartQuestion,
  type StartState,
  type Widening,
} from '@autopilot/contracts';
import {
  applyWidening,
  pickNext,
  QUESTIONS,
  reply,
  type Situation,
  type StartLexicon,
} from '@autopilot/core';

export interface ExplainArgs {
  readonly state: StartState;
  /** Null when nothing was counted, or the count failed. */
  readonly counts: StartCounts | null;
  readonly count: 'ok' | 'refused' | 'not_counted';
  readonly jobsRefusedByLimit: boolean;
  /** The number the page showed before this answer, when it said so. */
  readonly previous: number | null;
  /** The screen cut something out of what was typed, or was unsure. */
  readonly leftOut: 'cut' | 'unsure' | null;
  readonly rulesOnlyNote: boolean;
  readonly choice: 'titles' | 'where' | null;
  readonly choiceName: string | null;
  readonly lexicon: StartLexicon | null;
}

export interface Explained {
  readonly lines: StartLine[];
  readonly next: StartNext | null;
  /** The facts the picker asked, to be written to `asked`. */
  readonly asked: readonly QuestionFact[];
}

const toLines = (s: Situation): StartLine[] => reply(s).map((l) => ({ id: l.id, text: l.text }));

const undecided = (counts: StartCounts, key: FactSet): number => counts.undecided[key] ?? 0;
const pairKey = (a: DependFact, b: DependFact): FactSet =>
  DEPEND_FACTS.indexOf(a) < DEPEND_FACTS.indexOf(b) ? `${a}+${b}` : `${b}+${a}`;

/** What the questions now asked settle, and each one's own gain: the same sums as the picker's. */
function settledBy(
  counts: StartCounts,
  asked: readonly DependFact[],
): { settled: number | null; gains: Map<DependFact, number> } {
  const [a, b] = asked;
  const gains = new Map<DependFact, number>();
  if (a === undefined) return { settled: null, gains };
  if (b === undefined) {
    const v = undecided(counts, a);
    gains.set(a, v);
    return { settled: v, gains };
  }
  const ab = undecided(counts, pairKey(a, b));
  gains.set(a, undecided(counts, a) + ab);
  gains.set(b, undecided(counts, b) + ab);
  return { settled: undecided(counts, a) + undecided(counts, b) + ab, gains };
}

const isDepend = (f: QuestionFact): f is DependFact =>
  (DEPEND_FACTS as readonly string[]).includes(f);

function questionLine(fact: QuestionFact, gain: number): StartLine[] {
  if (fact === 'level' || fact === 'lowestPay' || fact === 'workType') {
    return toLines({ is: 'question', fact });
  }
  return toLines({ is: 'question', fact, n: gain });
}

function asQuestion(fact: QuestionFact, gain: number): StartQuestion {
  const line = questionLine(fact, gain)[0] ?? { id: '', text: '' };
  const answers = QUESTIONS[fact].answers.map((a) => ({
    label: a.label,
    value: a.value,
  }));
  return { fact, line, answers };
}

const placeNames = new WeakMap<StartLexicon, Map<string, string>>();
function nameOfPlace(lex: StartLexicon | null, id: string | undefined): string | null {
  if (lex === null || id === undefined) return null;
  let names = placeNames.get(lex);
  if (names === undefined) {
    names = new Map();
    for (const rows of lex.places.values()) for (const r of rows) names.set(r.id, r.name);
    placeNames.set(lex, names);
  }
  return names.get(id) ?? null;
}

function titleName(lex: StartLexicon | null, id: string): string | null {
  if (lex === null) return null;
  for (const e of lex.titles.values()) if (e.id === id) return e.name;
  return null;
}

/** The sentence of a widening, or null when a name it needs is not known. */
function widenLines(
  state: StartState,
  offer: Widening,
  adds: number,
  lex: StartLexicon | null,
): StartLine[] | null {
  const first = state.facts.where?.value.places[0]?.placeId;
  const place = nameOfPlace(lex, first);
  switch (offer.kind) {
    case 'add_remote':
      return toLines({ is: 'widen', kind: 'add_remote', adds });
    case 'add_hybrid':
    case 'add_onsite':
      return place === null ? null : toLines({ is: 'widen', kind: offer.kind, adds, place });
    case 'wider_radius':
      return place === null
        ? null
        : toLines({ is: 'widen', kind: 'wider_radius', adds, place, radiusKm: offer.radiusKm });
    case 'lower_pay':
      return toLines({ is: 'widen', kind: 'lower_pay', adds, yearly: yearlyPay(offer.pay) });
    case 'similar_titles': {
      const title = titleName(lex, offer.titles[0] ?? '');
      return title === null ? null : toLines({ is: 'widen', kind: 'similar_titles', adds, title });
    }
  }
}

const WIDEN_FACTS = ['where', 'titles', 'lowestPay'] as const;

/** The facts that taking a widening changes, as the values a tap on it sends. */
function widenSet(state: StartState, offer: Widening): StartFactValues {
  const after = applyWidening(state, offer).facts;
  const set: Record<string, unknown> = {};
  for (const key of WIDEN_FACTS) {
    const now = after[key]?.value;
    const was = state.facts[key]?.value;
    if (now !== undefined && JSON.stringify(now) !== JSON.stringify(was)) set[key] = now;
  }
  return StartFactValues.parse(set);
}

function counted(args: ExplainArgs, counts: StartCounts): Explained {
  const picked = pickNext(args.state, counts);
  const askFacts = 'ask' in picked ? picked.ask : [];
  const { settled, gains } = settledBy(counts, askFacts.filter(isDepend));
  const head = toLines({
    is: 'counted',
    fits: counts.fits,
    depends: counts.depends,
    settled,
    questions: askFacts.filter(isDepend).length,
    previous: args.previous,
  });
  if ('ask' in picked) {
    const questions = picked.ask.map((f) => asQuestion(f, gains.get(f as DependFact) ?? 0));
    return {
      lines: head,
      next: { is: 'ask', questions },
      asked: picked.ask,
    };
  }
  if ('widen' in picked) {
    const adds = counts.widenings.find((w) => w.offer.kind === picked.widen.kind)?.adds ?? 0;
    const line = widenLines(args.state, picked.widen, adds, args.lexicon);
    if (line !== null) {
      return {
        lines: head,
        next: {
          is: 'widen',
          offer: picked.widen,
          line: line[0] as StartLine,
          set: widenSet(args.state, picked.widen),
        },
        asked: [],
      };
    }
  }
  return { lines: head, next: null, asked: [] };
}

export function explain(args: ExplainArgs): Explained {
  const lines: StartLine[] = [];
  if (args.leftOut !== null)
    lines.push(...toLines({ is: 'left_out', unsure: args.leftOut === 'unsure' }));
  if (args.rulesOnlyNote) lines.push(...toLines({ is: 'rules_only' }));
  const stage = stageOf(args.state.facts);
  if (args.choice === 'titles') return done(lines, toLines({ is: 'which_title' }));
  if (args.choice === 'where') {
    return done(lines, toLines({ is: 'which_place', name: args.choiceName ?? '' }));
  }
  if (stage === 'needs_titles') return done(lines, toLines({ is: 'ask_titles' }));
  if (stage === 'needs_where') return done(lines, toLines({ is: 'ask_where' }));
  if (args.count === 'refused') return done(lines, toLines({ is: 'limit', of: 'counts' }));
  if (args.counts === null) return done(lines, []);
  const c = counted(args, args.counts);
  const more = args.jobsRefusedByLimit ? toLines({ is: 'limit', of: 'jobs' }) : [];
  return { ...c, lines: [...lines, ...c.lines, ...more] };
}

const done = (before: StartLine[], more: StartLine[]): Explained => ({
  lines: [...before, ...more],
  next: null,
  asked: [],
});
