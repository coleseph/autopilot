/**
 * extractRequirements for the synthetic postings: every bullet line is a requirement, classified by
 * keyword. A line mentioning "preferred" or "nice to have" is optional.
 */
import type { ExtractRequirementsOutput } from '@autopilot/llm-gateway';
import { clip, str, type Input } from './util.js';

type Req = ExtractRequirementsOutput['requirements'][number];
type Seniority = NonNullable<ExtractRequirementsOutput['seniority']>;

const KINDS: readonly (readonly [Req['kind'], RegExp])[] = [
  ['authorization', /\b(authori[sz]ed to work|work authori[sz]ation|visa)\b/i],
  ['certification', /\b(certif\w+|licen[cs]e)\b/i],
  ['education', /\b(degree|bachelor|master|phd)\b/i],
  ['language', /\b(fluent|english|spanish|french|german)\b/i],
  ['experience', /\b\d+\+?\s*years?\b/i],
  ['skill', /./],
];
const SENIORITY: readonly (readonly [Seniority, RegExp])[] = [
  ['intern', /\bintern\b/i],
  ['director', /\bdirector\b/i],
  ['manager', /\bmanager\b/i],
  ['principal', /\bprincipal\b/i],
  ['staff', /\bstaff\b/i],
  ['senior', /\b(senior|sr\.?)\b/i],
  ['junior', /\b(junior|jr\.?|associate)\b/i],
];

export function requirementsOf(description: string): Req[] {
  const out: Req[] = [];
  for (const raw of description.split('\n')) {
    const m = /^\s*[-*•]\s+(.+)$/.exec(raw);
    const line = m?.[1]?.trim();
    if (line === undefined || line.length === 0) continue;
    const years = /(\d{1,2})\+?\s*years?/i.exec(line);
    out.push({
      text: clip(line, 200),
      kind: KINDS.find(([, re]) => re.test(line))?.[0] ?? 'other',
      required: !/\b(preferred|nice to have|bonus|plus)\b/i.test(line),
      years: years?.[1] === undefined ? null : Math.min(40, Number(years[1])),
    });
  }
  return out;
}

export const seniorityOf = (title: string): Seniority | null =>
  SENIORITY.find(([, re]) => re.test(title))?.[0] ?? null;

export function extractRequirements(input: Input): ExtractRequirementsOutput {
  return {
    requirements: requirementsOf(str(input, 'description')),
    seniority: seniorityOf(str(input, 'title')),
  };
}
