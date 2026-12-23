/**
 * parseResume for the synthetic persona: a line parser, not a model. Headers look like
 * `Title, Employer, March 2019 - Present` and bullets start with `- `. Every quote is a line of the
 * input as given, so packages/core validateProposal finds it in the text.
 */
import type { ParseResumeOutput } from '@autopilot/llm-gateway';

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const TOOLS = ['TypeScript', 'Postgres', 'Go', 'Python', 'Kafka', 'Redis', 'Kubernetes', 'AWS'];
// No regular expression runs over a whole input line (CodeQL js/polynomial-redos): lines are
// split on fixed separators and only short, anchored tokens are matched.
const DATE_TOKEN = /^(?:[A-Za-z]{3,9} )?\d{4}$/;
const MAX_LINE = 300;

interface Header {
  readonly title: string;
  readonly employer: string;
  readonly start: string;
  readonly end: string;
}

/** `Title, Employer, <start> - <end>`; the dates part is the text after the last comma. */
function parseHeader(line: string): Header | null {
  if (line.length > MAX_LINE) return null;
  const parts = line.split(',').map((p) => p.trim());
  if (parts.length !== 3) return null;
  const [title = '', employer = '', dates = ''] = parts;
  const sep = dates.includes('–') ? '–' : '-';
  const range = dates.split(sep).map((d) => d.trim().replace(/ +/g, ' '));
  if (range.length !== 2 || title === '' || employer === '') return null;
  const [start = '', end = ''] = range;
  if (!DATE_TOKEN.test(start)) return null;
  if (end.toLowerCase() !== 'present' && !DATE_TOKEN.test(end)) return null;
  return { title, employer, start, end };
}

/** The number written just before the first `%`, if any (`40%` gives 40). */
function percentIn(text: string): number | null {
  const at = text.indexOf('%');
  if (at <= 0) return null;
  let i = at;
  while (i > 0 && '0123456789.'.includes(text.charAt(i - 1))) i -= 1;
  const n = Number(text.slice(i, at));
  return i === at || !Number.isFinite(n) ? null : n;
}

type Role = ParseResumeOutput['roles'][number];
type YearMonth = NonNullable<Role['start']>;

function yearMonth(s: string): YearMonth {
  const [a, b] = s.split(' ');
  if (b === undefined) return { year: Number(a), month: null };
  const m = MONTHS.indexOf((a ?? '').toLowerCase());
  return { year: Number(b), month: m < 0 ? null : m + 1 };
}

function toolsIn(text: string): string[] {
  return TOOLS.filter((t) => new RegExp(`\\b${t}\\b`).test(text));
}

export function parseResume(input: Readonly<Record<string, unknown>>): ParseResumeOutput {
  const text = typeof input['resume'] === 'string' ? input['resume'] : '';
  const roles: Role[] = [];
  const skills = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const header = parseHeader(line);
    if (header !== null) {
      const { title, employer, start, end } = header;
      roles.push({
        kind: 'role',
        employer,
        title,
        location: null,
        employmentType: null,
        start: yearMonth(start),
        end: end.toLowerCase() === 'present' ? 'present' : yearMonth(end),
        headerQuote: line,
        facts: [],
      });
      continue;
    }
    const role = roles.at(-1);
    if (!line.startsWith('- ') || role === undefined) continue;
    const fact = line.slice(2).trim();
    if (fact.length < 3) continue;
    const pct = percentIn(fact);
    const tools = toolsIn(fact);
    for (const t of tools) if (!skills.has(t)) skills.set(t, fact);
    role.facts.push({
      text: fact,
      quote: fact,
      metric: pct === null ? null : { value: pct, unit: '%' },
      tools,
    });
  }
  return {
    roles,
    projects: [],
    skills: [...skills].map(([name, quote]) => ({ name, quote })),
  };
}
