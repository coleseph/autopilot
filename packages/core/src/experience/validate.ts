/**
 * Validation of a parseResume proposal (docs/design/T-203.md section 7). The model output is a
 * proposal; this code decides what is stored. Every stored fact carries a span into the original
 * (normalized, unredacted) text, and no stored fact claims a number, tool or outcome its source
 * line does not state.
 */
import { checkFaithfulness, toolInQuotes } from './faithfulness.js';
import { locateQuote, looseView, type Span } from './locate.js';
import { normalizeLoose } from './normalize.js';
import type { Redaction } from './redact.js';

// ---- Proposal shape (structurally the parseResume route output; core cannot import the gateway)

export interface ProposedYearMonth {
  year: number;
  month: number | null;
}
export interface ProposedFact {
  text: string;
  quote: string;
  metric: { value: number; unit: string } | null;
  tools: string[];
}
export interface ProposedRole {
  kind: 'role' | 'education' | 'volunteer';
  employer: string | null;
  title: string;
  location: string | null;
  employmentType: 'full_time' | 'part_time' | 'contract' | 'internship' | 'freelance' | null;
  start: ProposedYearMonth | null;
  end: ProposedYearMonth | 'present' | null;
  headerQuote: string;
  facts: ProposedFact[];
}
export interface ProposedResume {
  roles: ProposedRole[];
  projects: {
    name: string;
    description: string | null;
    urlPlaceholder: string | null;
    quote: string;
    facts: ProposedFact[];
  }[];
  skills: { name: string; quote: string }[];
}

// ---- Validated output, spans in original-text offsets

export interface ValidDate {
  /** First day of the period, ISO `YYYY-MM-DD`. */
  date: string;
  precision: 'year' | 'month';
}
export interface ValidFact {
  text: string;
  metric: { value: number; unit: string } | null;
  tools: string[];
  span: Span;
  /** The model's text was unfaithful and was replaced with the source line. */
  rewritten: boolean;
}
export interface ValidRole {
  kind: ProposedRole['kind'];
  employer: string | null;
  title: string;
  location: string | null;
  employmentType: ProposedRole['employmentType'];
  start: ValidDate | null;
  end: ValidDate | null;
  isCurrent: boolean;
  header: Span;
  facts: ValidFact[];
}
export interface ValidProject {
  name: string;
  description: string | null;
  url: string | null;
  span: Span;
  facts: ValidFact[];
}
export interface ValidatedImport {
  roles: ValidRole[];
  projects: ValidProject[];
  skills: { name: string; span: Span }[];
  stats: {
    roles: number;
    facts: number;
    rolesDropped: number;
    factsDropped: number;
    factsRewritten: number;
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const PRESENT = /\b(?:present|current|currently|now|today|ongoing)\b/iu;

interface Ctx {
  red: Redaction;
  original: string;
  view: ReturnType<typeof looseView>;
  stats: ValidatedImport['stats'];
}

/** Validates `proposal` against the redacted text it was produced from. */
export function validateProposal(
  proposal: ProposedResume,
  red: Redaction,
  original: string,
): ValidatedImport {
  const ctx: Ctx = {
    red,
    original,
    view: looseView(red.text),
    stats: { roles: 0, facts: 0, rolesDropped: 0, factsDropped: 0, factsRewritten: 0 },
  };
  const roles: ValidRole[] = [];
  let cursor = 0;
  for (const role of proposal.roles) {
    const valid = validateRole(role, cursor, ctx);
    if (!valid) {
      ctx.stats.rolesDropped += 1;
      ctx.stats.factsDropped += role.facts.length;
      continue;
    }
    roles.push(valid.role);
    cursor = valid.redHeaderEnd;
  }
  const projects = proposal.projects.flatMap((p) => validateProject(p, ctx) ?? []);
  const skills = validateSkills(proposal.skills, ctx);
  ctx.stats.roles = roles.length;
  ctx.stats.facts =
    roles.reduce((n, r) => n + r.facts.length, 0) +
    projects.reduce((n, p) => n + p.facts.length, 0);
  return { roles, projects, skills, stats: ctx.stats };
}

function locateRed(quote: string, from: number, ctx: Ctx): Span | null {
  return locateQuote(ctx.red.text, quote, from, ctx.view);
}

export function looselyIn(value: string, quote: string): boolean {
  const v = normalizeLoose(value);
  return v.length > 0 && normalizeLoose(quote).includes(v);
}

function validateRole(
  role: ProposedRole,
  from: number,
  ctx: Ctx,
): { role: ValidRole; redHeaderEnd: number } | null {
  const header = locateRed(role.headerQuote, from, ctx);
  if (!header || !looselyIn(role.title, role.headerQuote)) return null;
  const employer =
    role.employer !== null && looselyIn(role.employer, role.headerQuote) ? role.employer : null;
  const window = dateWindow(ctx.red.text, header);
  const start = role.start ? checkedDate(role.start, window) : null;
  const isCurrent = role.end === 'present' && PRESENT.test(window);
  const end = role.end && role.end !== 'present' ? checkedDate(role.end, window) : null;
  const quotes = [role.headerQuote, ...role.facts.map((f) => f.quote)];
  const facts = validateFacts(role.facts, header[1], quotes, ctx);
  return {
    role: {
      kind: role.kind,
      employer,
      title: role.title,
      location: role.location,
      employmentType: role.employmentType,
      start,
      end,
      isCurrent,
      header: ctx.red.toOriginal(header[0], header[1]),
      facts,
    },
    redHeaderEnd: header[1],
  };
}

/**
 * The header line, the line before it and the two lines after it: where a role's dates may be
 * written (two-line headers put the employer and dates on one line and the title on the next).
 */
function dateWindow(text: string, header: Span): string {
  let end = header[1];
  for (let i = 0; i < 3 && end < text.length; i += 1) {
    const nl = text.indexOf('\n', end + (i === 0 ? 0 : 1));
    end = nl < 0 ? text.length : nl;
  }
  const headerLine = text.lastIndexOf('\n', header[0] - 1);
  const start = headerLine <= 0 ? 0 : text.lastIndexOf('\n', headerLine - 1) + 1;
  return text.slice(start, end);
}

/** A date is kept only if its year (and month, when given) is written near the header. */
export function checkedDate(d: ProposedYearMonth, window: string): ValidDate | null {
  const year = String(d.year);
  if (!new RegExp(`(?<!\\d)(?:${year}|'${year.slice(2)})(?!\\d)`, 'u').test(window)) return null;
  const month = d.month === null ? null : monthWritten(d.month, d.year, window) ? d.month : null;
  const mm = String(month ?? 1).padStart(2, '0');
  return { date: `${year}-${mm}-01`, precision: month === null ? 'year' : 'month' };
}

function monthWritten(month: number, year: number, window: string): boolean {
  const name = MONTHS[month - 1] ?? '';
  const w = window.toLowerCase();
  if (new RegExp(`\\b${name}`, 'u').test(w)) return true;
  const yy = String(year).slice(2);
  const m = String(month);
  // 03/2021, 3.21, 03-2021 (month first) or 2021-03, 2021/3 (ISO order).
  return (
    new RegExp(`(?<!\\d)0?${m}[/.-](?:${String(year)}|${yy})(?!\\d)`, 'u').test(w) ||
    new RegExp(`(?<!\\d)${String(year)}[/.-]0?${m}(?!\\d)`, 'u').test(w)
  );
}

function validateFacts(
  facts: ProposedFact[],
  from: number,
  roleQuotes: string[],
  ctx: Ctx,
): ValidFact[] {
  const out: ValidFact[] = [];
  let cursor = from;
  for (const f of facts) {
    const red = locateRed(f.quote, cursor, ctx);
    if (!red) {
      ctx.stats.factsDropped += 1;
      continue;
    }
    cursor = red[1];
    out.push(checkFact(f, ctx.red.toOriginal(red[0], red[1]), roleQuotes, ctx));
  }
  return out;
}

/** The source line without its bullet marker: what replaces an unfaithful text. */
function sourceText(original: string, span: Span): string {
  return original.slice(span[0], span[1]).replace(/^-\s+/u, '').trim();
}

function checkFact(f: ProposedFact, span: Span, roleQuotes: string[], ctx: Ctx): ValidFact {
  const tools = f.tools.filter((t) => toolInQuotes(t, roleQuotes));
  const { numbersOk, wordsOk } = checkFaithfulness(f.text, f.quote, f.metric?.value ?? null);
  const placeholder = /\[(?:URL_\d+|EMAIL|PHONE|ADDRESS|NAME|REDACTED)\]/u.test(f.text);
  if (numbersOk && wordsOk && !placeholder) {
    return { text: f.text.trim(), metric: f.metric, tools, span, rewritten: false };
  }
  ctx.stats.factsRewritten += 1;
  const metric =
    f.metric && checkFaithfulness('', f.quote, f.metric.value).numbersOk ? f.metric : null;
  return { text: sourceText(ctx.original, span), metric, tools, span, rewritten: true };
}

function validateProject(p: ProposedResume['projects'][number], ctx: Ctx): ValidProject | null {
  const red = locateRed(p.quote, 0, ctx);
  if (!red || !looselyIn(p.name, p.quote)) {
    ctx.stats.factsDropped += p.facts.length;
    return null;
  }
  const url = p.urlPlaceholder !== null ? (ctx.red.urls.get(p.urlPlaceholder) ?? null) : null;
  const quotes = [p.quote, ...p.facts.map((f) => f.quote)];
  const description =
    p.description !== null && checkFaithfulness(p.description, quotes.join(' '), null).numbersOk
      ? p.description
      : null;
  return {
    name: p.name,
    description,
    url,
    span: ctx.red.toOriginal(red[0], red[1]),
    facts: validateFacts(p.facts, red[1], quotes, ctx),
  };
}

function validateSkills(skills: ProposedResume['skills'], ctx: Ctx): ValidatedImport['skills'] {
  const seen = new Set<string>();
  const out: ValidatedImport['skills'] = [];
  for (const s of skills) {
    const key = normalizeLoose(s.name);
    if (seen.has(key) || !toolInQuotes(s.name, [s.quote])) continue;
    const red = locateRed(s.quote, 0, ctx);
    if (!red) continue;
    seen.add(key);
    out.push({ name: s.name.trim(), span: ctx.red.toOriginal(red[0], red[1]) });
  }
  return out;
}
