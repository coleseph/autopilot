/**
 * Employment type (T-830): full-time, part-time, contract, internship or temporary. A hiring system
 * that states the type wins; only then are the title's own words read. Nothing is guessed: a posting
 * that says nothing has no type, so a person who chose "contract" never loses a job over it, and
 * is never shown a job stated as another type. Pure.
 */
import type { EmploymentType } from '@autopilot/contracts';

export type { EmploymentType };

/** Where a stored type came from: the hiring system's own field, or the title's words. */
export type EmploymentTypeSource = 'ats' | 'title';

// A word names the terms of the job only when it qualifies the job: as the head of the title, in
// brackets, or after a dash at the end. Before a role word ("Intern Recruiter", "Contractor Safety",
// "Temporary Staffing Recruiter") or as the object after a comma ("Recruiter, Interns") it names the
// work, so those stay null (the second reviewer's nine titles, T-830 part 1).
const HEAD_END = /[,|:(/]| [-–—] /;
const TAIL_START = / [-–—] |\(/;
const TAIL_COMMA = / [-–—] |[(,]/;
const YEAR = /^\(?\d{4}\)?$/;
const SEASONS: ReadonlySet<string> = new Set(['summer', 'winter', 'spring', 'fall']);
const INTERN_WORDS: ReadonlySet<string> = new Set(['intern', 'internship']);
/** The longest title read: anything longer is cut, so the matching below stays cheap. */
const TITLE_MAX = 300;

/** A head counts when it ends in the singular word, with an optional year after it. */
function endsInIntern(head: string): boolean {
  const words = head.toLowerCase().split(' ');
  if (words.length > 1 && YEAR.test(words[words.length - 1] ?? '')) words.pop();
  return INTERN_WORDS.has(words[words.length - 1] ?? '');
}

/** A trailing qualifier is exactly the word, with an optional season and year around it. */
function isInternTail(tail: string): boolean {
  const words = tail.toLowerCase().split(' ');
  if (SEASONS.has(words[0] ?? '')) words.shift();
  if (YEAR.test(words[0] ?? '')) words.shift();
  const word = words.shift();
  if (word === undefined || !INTERN_WORDS.has(word)) return false;
  return words.length === 0 || (words.length === 1 && YEAR.test(words[0] ?? ''));
}
// A role that runs internships ("Recruiting Coordinator - Internship") is not an intern.
const RUNS_INTERNS =
  /\b(?:of|for|and|manager|director|recruiter|recruiting|coordinator|head|lead|program|talent|sourcer|partner)\b/i;
const CONTRACT_TAIL = /^(?:contract|contractor|freelance|contract[- ]to[- ]hire)$/i;
const CONTRACT =
  /\bcontract[- ]to[- ]hire\b|\bcontract (?:role|position|basis)\b|\b\d+[- ]months? contract\b|\( ?(?:contract|contractor|freelance) ?\)/i;
const TEMPORARY_TAIL = /^(?:temporary|temp|seasonal)$/i;
const TEMPORARY_HEAD =
  /^(?:temporary|seasonal) (?:[a-z]+ )?(?:associate|cashier|worker|clerk|driver|laborer|attendant|helper|operator)\b/i;

const PART_TIME = /\bpart[- ]?time\b/i;
const FULL_TIME = /\bfull[- ]?time\b/i;

/** Single spaces only, and a bounded length; every pattern below reads this form. */
function tidy(title: string): string {
  return title.slice(0, TITLE_MAX).split(/\s+/).filter(Boolean).join(' ');
}

/** The text without closing brackets at its end. */
function unclosed(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ')' || text[end - 1] === ']' || text[end - 1] === ' '))
    end -= 1;
  return text.slice(0, end);
}

/** The title's head (before its first separator) and its trailing qualifier (after a dash or in brackets). */
function parts(title: string): { head: string; tail: string; terms: string } {
  const head = (title.split(HEAD_END)[0] ?? '').trim();
  const open = unclosed(title);
  const last = (xs: string[]): string => (xs.length > 1 ? (xs[xs.length - 1] ?? '').trim() : '');
  // After a comma a type qualifies the job ("Agent, Temporary"), but an intern there is its object.
  return { head, tail: last(open.split(TAIL_START)), terms: last(open.split(TAIL_COMMA)) };
}

function isIntern(head: string, tail: string): boolean {
  return !RUNS_INTERNS.test(head) && (endsInIntern(head) || isInternTail(tail));
}

/**
 * The type the title itself states, or null. The first match in this order wins: an internship
 * that is also "part-time" is an internship, a contract that is "full-time" is a contract.
 */
export function employmentTypeFromTitle(raw: string): EmploymentType | null {
  const title = tidy(raw);
  const { head, tail, terms } = parts(title);
  if (isIntern(head, tail)) return 'internship';
  if (CONTRACT.test(title) || CONTRACT_TAIL.test(terms)) return 'contract';
  if (
    TEMPORARY_HEAD.test(title) ||
    TEMPORARY_TAIL.test(terms) ||
    /\( ?temp(?:orary)? ?\)/i.test(title)
  )
    return 'temporary';
  if (PART_TIME.test(title)) return 'part_time';
  if (FULL_TIME.test(title)) return 'full_time';
  return null;
}

/** What the rules store: the stated type when there is one, else the title's. */
export function readEmploymentType(
  stated: EmploymentType | null | undefined,
  title: string,
): { type: EmploymentType; source: EmploymentTypeSource } | null {
  if (stated !== null && stated !== undefined) return { type: stated, source: 'ats' };
  const fromTitle = employmentTypeFromTitle(title);
  return fromTitle === null ? null : { type: fromTitle, source: 'title' };
}
