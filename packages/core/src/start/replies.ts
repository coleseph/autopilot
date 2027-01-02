/**
 * Every sentence the start page can say (T-864, docs/design/T-864.md section 4). Each line comes
 * from a template whose numbers and looked-up names are inputs. No template outside `widen_*`
 * says that an answer adds, opens or unlocks jobs: only a widening may say "would add", because
 * that number was counted.
 */
import {
  COUNT_STOP,
  type QuestionFact,
  type StartFacts,
  type WideningKind,
} from '@autopilot/contracts';

export type TemplateId =
  | 'ask_titles'
  | 'ask_where'
  | 'which_title'
  | 'unknown_place'
  | 'which_place'
  | 'count'
  | 'depends_all'
  | 'depends_some'
  | 'depends_only'
  | 'count_up'
  | 'count_down'
  | 'count_same'
  | 'count_still_stopped'
  | 'narrower_level'
  | 'few'
  | 'none'
  | 'none_alert'
  | `widen_${WideningKind}`
  | 'q_level'
  | 'q_lowest_pay'
  | 'q_work_type'
  | 'q_sponsorship'
  | 'q_us_person'
  | 'q_clearance'
  | 'rules_only'
  | 'left_out'
  | 'left_out_unsure'
  | 'limit_counts'
  | 'limit_jobs'
  | 'ask_pay_basis'
  | 'pay_total_unused'
  | 'cleared';

export interface Line {
  readonly id: TemplateId;
  readonly text: string;
}

/** `1,234`, and `10,000+` when the count stopped. */
export function showCount(n: number): string {
  const text = Math.min(COUNT_STOP, Math.max(0, Math.trunc(n))).toLocaleString('en-US');
  return n >= COUNT_STOP ? `${text}+` : text;
}

const one = (n: number): boolean => Math.trunc(n) === 1;
const usd = (n: number): string => `$${Math.trunc(n).toLocaleString('en-US')}`;

export type Situation =
  | { readonly is: 'ask_titles' }
  | { readonly is: 'ask_where' }
  | { readonly is: 'which_title' }
  | { readonly is: 'unknown_place' }
  /** More than one place has this name (T-866 D3); `name` is the catalogue's own spelling. */
  | { readonly is: 'which_place'; readonly name: string }
  | {
      readonly is: 'counted';
      readonly fits: number;
      readonly depends: number;
      /** How many of the roles that depend on a fact the questions now asked would settle; null when no question about a fact is asked. */
      readonly settled: number | null;
      /** How many questions about a fact are asked (1 or 2). */
      readonly questions: number;
      /** The count before the last answer, when there was one. */
      readonly previous: number | null;
    }
  | { readonly is: 'widen'; readonly kind: 'add_remote'; readonly adds: number }
  | {
      readonly is: 'widen';
      readonly kind: 'add_hybrid' | 'add_onsite';
      readonly adds: number;
      readonly place: string;
    }
  | {
      readonly is: 'widen';
      readonly kind: 'wider_radius';
      readonly adds: number;
      readonly place: string;
      readonly radiusKm: number;
    }
  | {
      readonly is: 'widen';
      readonly kind: 'lower_pay';
      readonly adds: number;
      readonly yearly: number;
    }
  | {
      readonly is: 'widen';
      readonly kind: 'similar_titles';
      readonly adds: number;
      readonly title: string;
    }
  | { readonly is: 'question'; readonly fact: 'level' | 'lowestPay' | 'workType' }
  | {
      readonly is: 'question';
      readonly fact: 'needsSponsorship' | 'usPerson' | 'clearance';
      /** The number of roles that state it (the fact's gain). */
      readonly n: number;
    }
  | { readonly is: 'rules_only' }
  | { readonly is: 'left_out'; readonly unsure: boolean }
  | { readonly is: 'limit'; readonly of: 'counts' | 'jobs' }
  /** A pay figure from someone with a sales title: base pay, or base pay and commission (T-867). */
  | { readonly is: 'ask_pay_basis'; readonly period: 'year' | 'hour'; readonly amount: number }
  | { readonly is: 'pay_total_unused' }
  | { readonly is: 'cleared' };

const line = (id: TemplateId, text: string): Line => ({ id, text });

const FIXED = {
  ask_titles: 'What kind of work are you looking for? A job title is enough.',
  ask_where: 'Where do you want to work? A city, or "remote".',
  which_title: "I'm not sure which job you mean. Is it one of these?",
  unknown_place: "I don't know a place called that. Try the nearest larger city.",
  count_still_stopped: 'Still more than 10,000.',
  narrower_level: 'That rules out some jobs that fitted before.',
  few: "That's all of them right now.",
  none: 'I found no open jobs like that right now.',
  none_alert: 'Once you have an account, I can tell you when one opens.',
  q_level: 'Which level are you looking for?',
  q_lowest_pay: "What is the lowest pay you'd take? It makes the list shorter.",
  q_work_type: 'Which kinds of job are you open to?',
  rules_only: "I'm working without AI right now, so short answers work best.",
  left_out:
    'I left out one personal detail. Employers sometimes ask for it, and you can answer privately later.',
  left_out_unsure: 'That may hold a personal detail, so I read only the job words in it.',
  limit_counts:
    "I can't count again for now. Your last number stays here, and you can sign up to go on.",
  limit_jobs: "I can't show more jobs here. You can sign up to see the rest.",
  cleared: 'Everything you told me is deleted.',
  pay_total_unused:
    "Job posts list base pay, so I can't compare a figure with commission in it. I haven't used it to shorten the list.",
} as const satisfies Partial<Record<TemplateId, string>>;

const fixed = (id: keyof typeof FIXED): Line => line(id, FIXED[id]);

function countLine(n: number): Line {
  return line('count', `${showCount(n)} ${one(n) ? 'job fits' : 'jobs fit'} that.`);
}

/** Both numbers must be real: past the stop they only say "at least". */
const allSettled = (settled: number, depends: number): boolean =>
  settled === depends && settled < COUNT_STOP;

function dependsLine(s: Extract<Situation, { is: 'counted' }>): Line[] {
  if (s.depends === 0) return [];
  const n = showCount(s.depends);
  if (s.fits === 0) {
    const jobs = one(s.depends) ? 'job depends' : 'jobs depend';
    return [
      line('depends_only', `Nothing fits for certain yet. ${n} ${jobs} on things I don't know.`),
    ];
  }
  if (s.settled === null) return [];
  const answers = s.questions === 1 ? 'one answer' : 'two answers';
  if (allSettled(s.settled, s.depends)) {
    return [
      line('depends_all', `Another ${n} ${one(s.depends) ? 'depends' : 'depend'} on ${answers}.`),
    ];
  }
  const settled = showCount(s.settled);
  const them = `${answers === 'one answer' ? 'One answer settles' : 'Two answers settle'} ${settled} of them.`;
  const verb = one(s.depends) ? 'depends' : 'depend';
  return [line('depends_some', `Another ${n} ${verb} on things I don't know yet. ${them}`)];
}

function changeLine(fits: number, previous: number): Line[] {
  if (fits >= COUNT_STOP && previous >= COUNT_STOP) return [fixed('count_still_stopped')];
  const verb = one(fits) ? 'fits' : 'fit';
  if (fits === previous) return [line('count_same', `Still ${showCount(fits)}.`)];
  const dir = fits > previous ? 'count_up' : 'count_down';
  const word = fits > previous ? 'up' : 'down';
  const main = line(
    dir,
    `${showCount(fits)} ${verb} you now, ${word} from ${showCount(previous)}.`,
  );
  return fits < previous ? [main, fixed('narrower_level')] : [main];
}

function counted(s: Extract<Situation, { is: 'counted' }>): Line[] {
  if (s.fits === 0 && s.depends === 0) return [fixed('none'), fixed('none_alert')];
  const head = s.previous === null ? [countLine(s.fits)] : changeLine(s.fits, s.previous);
  const lines = s.fits === 0 && s.previous === null ? [] : head;
  const few = s.fits + s.depends < 20 ? [fixed('few')] : [];
  return [...lines, ...dependsLine(s), ...few];
}

function widen(s: Extract<Situation, { is: 'widen' }>): Line[] {
  const n = showCount(s.adds);
  switch (s.kind) {
    case 'add_remote':
      return [line('widen_add_remote', `Remote jobs would add ${n}.`)];
    case 'add_hybrid':
      return [line('widen_add_hybrid', `Hybrid jobs in ${s.place} would add ${n}.`)];
    case 'add_onsite':
      return [line('widen_add_onsite', `On-site jobs in ${s.place} would add ${n}.`)];
    case 'wider_radius':
      return [
        line(
          'widen_wider_radius',
          `Looking up to ${String(s.radiusKm)} km around ${s.place} would add ${n}.`,
        ),
      ];
    case 'lower_pay':
      return [line('widen_lower_pay', `Going down to ${usd(s.yearly)} would add ${n}.`)];
    case 'similar_titles':
      return [line('widen_similar_titles', `Similar jobs, such as ${s.title}, would add ${n}.`)];
  }
}

function question(s: Extract<Situation, { is: 'question' }>): Line[] {
  switch (s.fact) {
    case 'level':
      return [fixed('q_level')];
    case 'lowestPay':
      return [fixed('q_lowest_pay')];
    case 'workType':
      return [fixed('q_work_type')];
    case 'needsSponsorship': {
      const own = one(s.n)
        ? "1 of these jobs says it doesn't sponsor."
        : `${showCount(s.n)} of these jobs say they don't sponsor.`;
      return [
        line('q_sponsorship', `Do you need a visa sponsor for a US job, now or later? ${own}`),
      ];
    }
    case 'usPerson': {
      const own = one(s.n)
        ? '1 of these jobs is open only to US citizens or permanent residents.'
        : `${showCount(s.n)} of these jobs are open only to US citizens or permanent residents.`;
      return [line('q_us_person', `${own} Are you one?`)];
    }
    case 'clearance': {
      const own = one(s.n)
        ? '1 of these jobs needs a security clearance.'
        : `${showCount(s.n)} of these jobs need a security clearance.`;
      return [line('q_clearance', `${own} Do you hold one now?`)];
    }
  }
}

type Handlers = {
  readonly [K in Situation['is']]: (s: Extract<Situation, { is: K }>) => Line[];
};

const HANDLERS: Handlers = {
  ask_titles: () => [fixed('ask_titles')],
  ask_where: () => [fixed('ask_where')],
  which_title: () => [fixed('which_title')],
  unknown_place: () => [fixed('unknown_place')],
  which_place: (s) => [
    line('which_place', `There is more than one place called ${s.name}. Which one do you mean?`),
  ],
  rules_only: () => [fixed('rules_only')],
  cleared: () => [fixed('cleared')],
  ask_pay_basis: (s) => [
    line(
      'ask_pay_basis',
      `Is ${usd(s.amount)} ${s.period === 'hour' ? 'an hour' : 'a year'} your base pay, or base pay and commission together?`,
    ),
  ],
  pay_total_unused: () => [fixed('pay_total_unused')],
  counted,
  widen,
  question,
  left_out: (s) => [fixed(s.unsure ? 'left_out_unsure' : 'left_out')],
  limit: (s) => [fixed(s.of === 'counts' ? 'limit_counts' : 'limit_jobs')],
};

export function reply(s: Situation): readonly Line[] {
  const handle = HANDLERS[s.is] as (s: Situation) => Line[];
  return handle(s);
}

/** The tappable answers of each question, and the fact value each one sets. */
export type AnswerValue<K extends QuestionFact> = K extends 'lowestPay'
  ? never
  : NonNullable<StartFacts[K]>['value'];

export interface Answer<K extends QuestionFact> {
  readonly label: string;
  readonly value: AnswerValue<K>;
}

export interface Question<K extends QuestionFact> {
  readonly fact: K;
  readonly template: TemplateId;
  readonly answers: readonly Answer<K>[];
}

/** Free text and Skip are always there as well. Pay has no tapped answers: it is typed. */
export const QUESTIONS: { readonly [K in QuestionFact]: Question<K> } = {
  level: {
    fact: 'level',
    template: 'q_level',
    answers: [
      { label: 'Junior', value: 'junior' },
      { label: 'Mid-level', value: 'mid' },
      { label: 'Senior', value: 'senior' },
      { label: 'Staff or principal', value: 'staff' },
      { label: 'I manage a team', value: 'manager' },
      { label: 'I lead a department', value: 'director' },
    ],
  },
  lowestPay: { fact: 'lowestPay', template: 'q_lowest_pay', answers: [] },
  workType: {
    fact: 'workType',
    template: 'q_work_type',
    answers: [
      { label: 'Permanent', value: ['permanent'] },
      { label: 'Contract', value: ['contract'] },
      { label: 'Internship', value: ['internship'] },
      { label: 'Any of these', value: ['permanent', 'contract', 'internship'] },
    ],
  },
  needsSponsorship: {
    fact: 'needsSponsorship',
    template: 'q_sponsorship',
    answers: [
      { label: 'Yes, I need sponsorship', value: true },
      { label: 'No', value: false },
    ],
  },
  usPerson: {
    fact: 'usPerson',
    template: 'q_us_person',
    answers: [
      { label: 'Yes', value: true },
      { label: 'No', value: false },
    ],
  },
  clearance: {
    fact: 'clearance',
    template: 'q_clearance',
    answers: [
      { label: 'Yes, I hold one', value: 'held' },
      { label: 'No', value: 'none' },
    ],
  },
};
