/**
 * Words of employment in a text that rests on no job (T-844). A project, a course or volunteering
 * is good evidence, but it may never be written up as a job somebody held.
 */
import { normalizeLoose } from '../experience/normalize.js';
import { wordTokens } from './text.js';

/**
 * Words that say someone was employed (T-844). A claim that rests only on a project, a course or
 * volunteering may not use one unless a cited fact does: "worked as a developer" over a class
 * project invents a job. Job titles count too ("Backend engineer who built ..."). Checked as whole
 * words and two-word sequences.
 */
const EMPLOYMENT = new Set([
  ...(
    'employed employee employer employers employment job jobs position positions intern interns interned ' +
    'internship internships contractor contracting freelance freelancer freelanced freelancing colleague ' +
    'colleagues coworker coworkers co-worker co-workers boss payroll salary salaried full-time part-time ' +
    'joined professional professionally ' +
    'engineer developer programmer manager analyst administrator consultant specialist technician designer ' +
    'architect scientist assistant associate executive coder tutor teacher ' +
    'staff career tenure workplace hired company client clients customer customers'
  ).split(' '),
  ...[
    'worked at',
    'worked in',
    'worked for',
    'worked as',
    'working at',
    'working for',
    'working as',
    'work at',
    'work as',
    'work experience',
    'industry experience',
    'of experience',
    'experience as',
    'years experience',
    'my role',
    'role as',
    'role at',
    'on staff',
    'at work',
    'full time',
    'part time',
  ],
]);

const wordsOf = (s: string): string[] =>
  normalizeLoose(s)
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w !== '');

const wordSet = (s: string): ReadonlySet<string> => new Set(s.split(' '));
/** What follows a title that names the job applied for: "the Backend Engineer role". */
const OPENING = wordSet(
  'role roles position positions job jobs opening opportunity vacancy posting listing application team',
);
/** What comes before it: "for the Backend Engineer", "to Contoso", "join Contoso". */
const TOWARDS = wordSet('for to about regarding toward towards at join joining');
const HELD = wordSet('my our as');
const ARTICLES = wordSet('the a an your this that open');
/** Nouns that are the reader's, not the writer's, after "your": "your customers". */
const YOURS = wordSet('company workplace client clients customer customers staff');

/** Where one of the `named` entities starts at word `i`: how many words it covers, else 0. */
function namedAt(words: readonly string[], i: number, named: readonly (readonly string[])[]) {
  return Math.max(
    0,
    ...named
      .filter((e) => e.length > 0 && e.every((w, k) => words[i + k] === w))
      .map((e) => e.length),
  );
}

/**
 * The text without the places where it names the job applied for. A title counts as that only in
 * such a place: "for the Backend Engineer role" is taken out, "as a Backend Engineer" and "Engineer
 * who built" stay in and are checked like any other word. In a `heading` (a subject line) a title at
 * the start, alone or before "at", names the job too.
 */
function withoutNamedJob(text: string, named: readonly string[], heading: boolean): string {
  const entities = named.map(wordsOf);
  // Sentence by sentence, so the end of one never excuses the start of the next.
  return text
    .split(/[.!?\n]+/u)
    .map((sentence, n) => sentenceWithoutNamedJob(wordsOf(sentence), entities, heading && n === 0))
    .join(' . ');
}

/** The word before `i`, past an article: "for" in "for the Backend Engineer". */
function leadOf(words: readonly string[], i: number): string {
  const before = words[i - 1] ?? '';
  return ARTICLES.has(before) ? (words[i - 2] ?? '') : before;
}

/** Whether the title or company at word `i` stands where it names the job applied for. */
function namesTheJob(words: readonly string[], i: number, length: number, heading: boolean) {
  const next = words[i + length] ?? '';
  const lead = leadOf(words, i);
  // "In my Backend Engineer role", "as the Backend Engineer": a job held, not one applied for.
  if (HELD.has(lead)) return false;
  if (OPENING.has(next) || TOWARDS.has(lead)) return true;
  return heading && i === 0 && (next === '' || next === 'at');
}

function sentenceWithoutNamedJob(
  words: readonly string[],
  entities: readonly (readonly string[])[],
  heading: boolean,
): string {
  const out: string[] = [];
  let i = 0;
  for (const [n, word] of words.entries()) {
    if (n < i) continue;
    i = n + 1;
    const length = namedAt(words, n, entities);
    if (length > 0 && namesTheJob(words, n, length, heading)) {
      i = n + length + (OPENING.has(words[n + length] ?? '') ? 1 : 0);
      out.push('.');
    } else if (words[n - 1] !== 'your' || !YOURS.has(word)) out.push(word);
  }
  return out.join(' ');
}

/**
 * The words in `text` that claim employment and that `supportText` does not hold. `named` are the
 * posting's own title and company: naming the job applied for is no claim, but its words support
 * nothing else in the text.
 */
export function employmentWords(
  text: string,
  supportText: string,
  named: readonly string[] = [],
  heading = false,
): string[] {
  const support = wordTokens(supportText);
  return [...wordTokens(withoutNamedJob(text, named, heading))].filter(
    (t) => EMPLOYMENT.has(t) && !support.has(t),
  );
}
