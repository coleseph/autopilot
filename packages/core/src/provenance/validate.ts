/**
 * Provenance validator for a tailored resume (T-401). The honesty guarantee: a tailored document
 * may reorder, select and rephrase what the user has verified, never add to it. Pure; the
 * tailoring worker runs it on every model output and never renders a document with a block issue.
 */
import { toolInQuotes } from '../experience/faithfulness.js';
import { normalizeLoose } from '../experience/normalize.js';
import { checkClaim } from './claims.js';
import type {
  CitableFact,
  Claim,
  ProvenanceContext,
  ProvenanceIssue,
  ProvenanceReport,
  SourceRole,
  TailoredResume,
  TailoredSection,
} from './types.js';

/** A posting term in more claims than this reads as keyword stuffing even when each is supported. */
export const MAX_TERM_REPEATS = 3;
export const MAX_BULLETS_PER_SECTION = 8;

const same = (a: string | null, b: string | null): boolean =>
  (a === null ? '' : normalizeLoose(a)) === (b === null ? '' : normalizeLoose(b));

export function validateTailoredResume(
  doc: TailoredResume,
  ctx: ProvenanceContext,
): ProvenanceReport {
  const facts = new Map<string, CitableFact>(ctx.facts.map((f) => [f.id, f]));
  const roles = new Map(ctx.roles.map((r) => [r.id, r]));
  const issues: ProvenanceIssue[] = [];
  const claims: { claim: Claim; issues: ProvenanceIssue[] }[] = [];
  const base = {
    postingTerms: ctx.postingTerms,
    bannedPhrases: ctx.bannedPhrases,
    voice: ctx.voice ?? null,
  };

  if (doc.summary) {
    const found = checkClaim(doc.summary, facts, { ...base, path: 'summary' });
    claims.push({ claim: doc.summary, issues: found });
    issues.push(...found);
  }

  const seenRoles = new Set<string>();
  doc.sections.forEach((s, i) => {
    const path = `sections[${String(i)}]`;
    issues.push(...checkHeader(s, roles.get(s.roleId), seenRoles, path));
    if (s.bullets.length > MAX_BULLETS_PER_SECTION) {
      issues.push({ code: 'too_long', severity: 'block', path, detail: String(s.bullets.length) });
    }
    s.bullets.forEach((b, j) => {
      const found = checkClaim(b, facts, {
        ...base,
        path: `${path}.bullets[${String(j)}]`,
        itemId: s.roleId,
      });
      claims.push({ claim: b, issues: found });
      issues.push(...found);
    });
  });

  issues.push(
    ...checkSkills(doc.skills, ctx),
    ...checkRepetition(
      claims.map((c) => c.claim),
      ctx.postingTerms,
    ),
  );

  const clean = claims.filter((c) => !c.issues.some((x) => x.severity === 'block')).length;
  return {
    ok: !issues.some((x) => x.severity === 'block'),
    issues,
    coverage: claims.length === 0 ? 0 : clean / claims.length,
  };
}

/** A project or course shown as a job (or the other way round) is a false claim by itself. */
const sameKind = (h: TailoredSection['header'], role: SourceRole): boolean =>
  (h.kind ?? 'role') === (role.kind ?? 'role');

/** Header fields are copied from the stored role; any difference beyond case and spacing blocks. */
function checkHeader(
  s: TailoredSection,
  role: SourceRole | undefined,
  seen: Set<string>,
  path: string,
): ProvenanceIssue[] {
  if (role === undefined)
    return [{ code: 'unknown_role', severity: 'block', path, detail: s.roleId }];
  const out: ProvenanceIssue[] = [];
  if (seen.has(role.id)) out.push({ code: 'duplicate_role', severity: 'block', path });
  seen.add(role.id);
  const h = s.header;
  if (!same(h.title, role.title)) out.push({ code: 'title_mismatch', severity: 'block', path });
  if (!same(h.employer, role.employer))
    out.push({ code: 'employer_mismatch', severity: 'block', path });
  if (!sameKind(h, role)) out.push({ code: 'kind_mismatch', severity: 'block', path });
  if (h.startDate !== role.startDate) {
    out.push({ code: 'date_mismatch', severity: 'block', path, detail: 'start' });
  }
  if (h.endDate !== role.endDate || h.isCurrent !== role.isCurrent) {
    out.push({ code: 'date_mismatch', severity: 'block', path, detail: 'end' });
  }
  return out;
}

/** A skill may be listed when it is the user's own or a tool a citable fact names. */
export function isSkillSupported(skill: string, ctx: ProvenanceContext): boolean {
  const n = normalizeLoose(skill);
  return (
    ctx.userSkills.some((u) => normalizeLoose(u) === n) ||
    ctx.facts.some((f) => (f.tools ?? []).some((t) => normalizeLoose(t) === n))
  );
}

/** Skills: the user's own list, or a tool a citable fact names. Never a posting term on its own. */
function checkSkills(skills: readonly string[], ctx: ProvenanceContext): ProvenanceIssue[] {
  const out: ProvenanceIssue[] = [];
  skills.forEach((skill, k) => {
    if (!isSkillSupported(skill, ctx)) {
      out.push({
        code: 'unsupported_skill',
        severity: 'block',
        path: `skills[${String(k)}]`,
        detail: normalizeLoose(skill),
      });
    }
  });
  return out;
}

/** A supported term used in claim after claim is still stuffing. */
function checkRepetition(claims: readonly Claim[], terms: readonly string[]): ProvenanceIssue[] {
  return terms
    .filter((term) => claims.filter((c) => toolInQuotes(term, [c.text])).length > MAX_TERM_REPEATS)
    .map((term) => ({
      code: 'keyword_repetition' as const,
      severity: 'warn' as const,
      path: 'document',
      detail: normalizeLoose(term),
    }));
}

/**
 * Keeps only the bullets that pass on their own, so one bad bullet doesn't discard a whole
 * document. Header, skill and role issues are not repairable here: the caller regenerates or
 * renders from stored data. Returns the repaired document and the report on it.
 */
export function dropFailingBullets(
  doc: TailoredResume,
  ctx: ProvenanceContext,
): { doc: TailoredResume; report: ProvenanceReport; dropped: number } {
  const facts = new Map<string, CitableFact>(ctx.facts.map((f) => [f.id, f]));
  const base = {
    postingTerms: ctx.postingTerms,
    bannedPhrases: ctx.bannedPhrases,
    voice: ctx.voice ?? null,
  };
  const passes = (c: Claim, path: string, itemId?: string): boolean =>
    !checkClaim(
      c,
      facts,
      itemId === undefined ? { ...base, path } : { ...base, path, itemId },
    ).some((x) => x.severity === 'block');
  let dropped = 0;
  const summary = doc.summary && passes(doc.summary, 'summary') ? doc.summary : null;
  if (doc.summary && summary === null) dropped++;
  const sections = doc.sections.map((s) => {
    const bullets = s.bullets.filter((b) => passes(b, 'bullet', s.roleId));
    dropped += s.bullets.length - bullets.length;
    return { ...s, bullets };
  });
  const repaired: TailoredResume = { ...doc, summary, sections };
  return { doc: repaired, report: validateTailoredResume(repaired, ctx), dropped };
}
