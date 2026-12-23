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
const HEADER =
  /^(.+?),\s*(.+?),\s*((?:[A-Za-z]+\s+)?\d{4})\s*[-–]\s*((?:[A-Za-z]+\s+)?\d{4}|present)$/i;

type Role = ParseResumeOutput['roles'][number];
type YearMonth = NonNullable<Role['start']>;

function yearMonth(s: string): YearMonth {
  const [a, b] = s.trim().split(/\s+/);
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
    const header = HEADER.exec(line);
    if (header !== null) {
      const [, title = '', employer = '', start = '', end = ''] = header;
      roles.push({
        kind: 'role',
        employer,
        title,
        location: null,
        employmentType: null,
        start: yearMonth(start),
        end: /present/i.test(end) ? 'present' : yearMonth(end),
        headerQuote: line,
        facts: [],
      });
      continue;
    }
    const role = roles.at(-1);
    if (!line.startsWith('- ') || role === undefined) continue;
    const fact = line.slice(2).trim();
    if (fact.length < 3) continue;
    const pct = /(\d+(?:\.\d+)?)%/.exec(fact);
    const tools = toolsIn(fact);
    for (const t of tools) if (!skills.has(t)) skills.set(t, fact);
    role.facts.push({
      text: fact,
      quote: fact,
      metric: pct === null ? null : { value: Number(pct[1]), unit: '%' },
      tools,
    });
  }
  return {
    roles,
    projects: [],
    skills: [...skills].map(([name, quote]) => ({ name, quote })),
  };
}
