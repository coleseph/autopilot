/**
 * The fixed word lists of the start page reader (T-866 D2). Everything here is written by hand and
 * public; the lists that come from the catalogue are built in `lexicon.ts`.
 */
import type { StartLevel, WorkType } from '@autopilot/contracts';

/** Words that only mark a rung of a ladder: a title row loses them before it is indexed. */
export const LADDER_WORDS: ReadonlySet<string> = new Set([
  'senior',
  'junior',
  'staff',
  'principal',
  'lead',
  'associate',
  'group',
  'distinguished',
  'sr',
  'jr',
  'entry',
]);

/** Words that scope or join (D2 "Connectives"). */
export const CONNECTIVES: readonly string[] = [
  'or',
  'and',
  'not',
  'no',
  'without',
  'only',
  'except',
  'but',
  'actually',
  'instead',
  'also',
  'in',
  'near',
  'around',
  'at',
  'for',
  'with',
  'from',
  'to',
  'any',
  'anywhere',
];

/** Words that begin a "not" scope. `instead of` and `rather than` are read in `read.tokens.ts`. */
export const NEGATORS: ReadonlySet<string> = new Set([
  'not',
  'no',
  'without',
  'except',
  'never',
  "don't",
  'dont',
  "won't",
  'wont',
  "doesn't",
  "can't",
  'cant',
  "isn't",
  "aren't",
  "wouldn't",
  'nothing',
]);

/** Words that join a new value to the old one instead of replacing it. */
export const ADDING_WORDS: ReadonlySet<string> = new Set(['also', 'or', 'add', 'plus', 'too']);

/** Words that make the guess "a place" lose to "a kind of work" unless a place word stands before. */
export const PLACE_LEADS: ReadonlySet<string> = new Set(['in', 'near', 'around', 'at', 'within']);

export type Mode = 'remote' | 'hybrid' | 'onsite';

/** Phrases by words, after folding. Longest phrase wins. */
export const MODE_PHRASES: Readonly<Record<string, Mode>> = {
  remote: 'remote',
  remotely: 'remote',
  wfh: 'remote',
  'work from home': 'remote',
  'working from home': 'remote',
  telecommute: 'remote',
  telecommuting: 'remote',
  'fully remote': 'remote',
  distributed: 'remote',
  hybrid: 'hybrid',
  onsite: 'onsite',
  'on site': 'onsite',
  'in office': 'onsite',
  'in the office': 'onsite',
  'in person': 'onsite',
  'office based': 'onsite',
  'on location': 'onsite',
};

/** `null` is a phrase that says nothing and is used up. */
export const WORK_TYPE_PHRASES: Readonly<Record<string, WorkType | null>> = {
  permanent: 'permanent',
  perm: 'permanent',
  'full time': null,
  fulltime: null,
  'part time': null,
  parttime: null,
  contract: 'contract',
  contractor: 'contract',
  contracting: 'contract',
  'contract to hire': 'contract',
  c2c: 'contract',
  c2h: 'contract',
  'corp to corp': 'contract',
  freelance: 'contract',
  freelancer: 'contract',
  '1099': 'contract',
  temp: 'contract',
  temporary: 'contract',
  intern: 'internship',
  interns: 'internship',
  internship: 'internship',
  internships: 'internship',
  'summer intern': 'internship',
  'summer internship': 'internship',
  coop: 'internship',
};

/** Level words that stand alone, read where no title carries them. */
export const LEVEL_PHRASES: Readonly<Record<string, StartLevel>> = {
  junior: 'junior',
  jr: 'junior',
  'new grad': 'junior',
  'new grads': 'junior',
  'new graduate': 'junior',
  'entry level': 'junior',
  'early career': 'junior',
  'mid level': 'mid',
  midlevel: 'mid',
  intermediate: 'mid',
  senior: 'senior',
  sr: 'senior',
  staff: 'staff',
  principal: 'principal',
  distinguished: 'distinguished',
  director: 'director',
  'vice president': 'vp',
  vp: 'vp',
  'c level': 'c_level',
};

/** "I manage a team" and its kin. */
export const MANAGER_SAYINGS: RegExp =
  /\bi (?:manage|lead|run) (?:a |the |my )?(?:team|people|engineers|reports)\b|\bpeople manager\b|\bmanage people\b/u;

/** Common words that are one edit from a title or a place word; they never get "corrected". */
export const COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    'looking want wanted wants work working works worked job jobs role roles position positions ' +
    'career careers opening openings hiring hire hired find finding search searching seek seeking ' +
    'need needs needed would could should maybe prefer preferably ideally something anything ' +
    'everything company companies startup startups small large place places location locations ' +
    'where there their these those other others about after again always around before between ' +
    'being below during either every first found great having might might never often please ' +
    'really right should since still their thing things think though three through today under ' +
    'until using which while whole whose within without years year month months week weeks hour ' +
    'hours salary money minimum least least least least hello thanks thank sorry okay yeah yes ' +
    'nope sure great good best better lots many much more most some such than then them they ' +
    'time times town city state country experience experienced level levels entry type types ' +
    'kind kinds field fields area areas industry industries remote hybrid onsite contract ' +
    'permanent temporary internship sponsorship visa citizen clearance resume skills skill ' +
    'degree school college university graduate graduated student students recent currently ' +
    'current present future start started starting begin leaving change changing switch ' +
    'switching move moving relocate relocating relocation travel traveling open opening ' +
    'available availability immediately soon asap flexible flexibility benefits insurance'
  ).split(' '),
);
