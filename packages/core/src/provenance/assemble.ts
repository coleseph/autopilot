/**
 * Assembles a tailored resume from the model's draft (T-401). Deterministic where the structure is
 * known: role headers are copied from the stored roles, never taken from the model, and only roles
 * the selection offered can appear. Then the validator decides what survives. A role whose every
 * bullet fails falls back to its selected facts' own text, so the document never loses a role
 * because of a bad rephrase.
 */
import type { SelectedRole } from './select.js';
import type {
  Claim,
  ProvenanceContext,
  ProvenanceReport,
  SourceRole,
  TailoredResume,
  TailoredSection,
} from './types.js';
import { isJob, type EvidenceKind } from './types.js';
import { checkClaim } from './claims.js';
import { dropFailingBullets, isSkillSupported, validateTailoredResume } from './validate.js';

/** What the tailoring route returns: no headers, only role ids, claims and skills. */
export interface TailorDraft {
  readonly summary: Claim | null;
  readonly sections: readonly { readonly roleId: string; readonly bullets: readonly Claim[] }[];
  readonly skills: readonly string[];
}

export interface AssembleResult {
  readonly doc: TailoredResume;
  readonly report: ProvenanceReport;
  /** Claims removed because they failed validation. */
  readonly dropped: number;
  /** Roles whose bullets were replaced by their facts' own text. */
  readonly fallbackRoles: number;
  /** Every fact id the final document cites. */
  readonly factIds: readonly string[];
}

/** Fallback bullets per role when all of the model's bullets for it failed. */
export const FALLBACK_BULLETS = 3;

const headerOf = (r: SourceRole): TailoredSection['header'] => ({
  title: r.title,
  employer: r.employer,
  startDate: r.startDate,
  endDate: r.endDate,
  isCurrent: r.isCurrent,
  // Left out for a job, so documents of people with only jobs are what they were before T-844.
  ...(isJob(r) ? {} : { kind: r.kind }),
});

/** The role's selected facts in their own words, keeping only those that pass on their own. */
function fallbackBullets(
  roleId: string,
  selected: SelectedRole | undefined,
  ctx: ProvenanceContext,
): Claim[] {
  const facts = selected?.facts ?? [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const opts = {
    path: 'fallback',
    itemId: roleId,
    postingTerms: ctx.postingTerms,
    bannedPhrases: ctx.bannedPhrases,
  };
  return facts
    .map((f) => ({ text: f.text, factIds: [f.id] }))
    .filter((c) => !checkClaim(c, byId, opts).some((i) => i.severity === 'block'))
    .slice(0, FALLBACK_BULLETS);
}

export function assembleTailoredResume(
  draft: TailorDraft,
  selection: readonly SelectedRole[],
  ctx: ProvenanceContext,
): AssembleResult {
  const offered = new Map(selection.map((s) => [s.role.id, s]));
  const fromModel = new Map<string, readonly Claim[]>();
  for (const s of draft.sections) {
    // First section per role wins; roles the selection did not offer are dropped.
    if (offered.has(s.roleId) && !fromModel.has(s.roleId)) fromModel.set(s.roleId, s.bullets);
  }
  const skillSet = new Map<string, string>();
  for (const s of draft.skills) {
    const k = s.trim().toLowerCase();
    if (k !== '' && !skillSet.has(k)) skillSet.set(k, s.trim());
  }
  // Selection order (newest first), not the model's order.
  const sections: TailoredSection[] = selection.map((s) => ({
    roleId: s.role.id,
    header: headerOf(s.role),
    bullets: fromModel.get(s.role.id) ?? [],
  }));
  const skills = [...skillSet.values()];
  const draftDoc: TailoredResume = {
    summary: draft.summary,
    sections,
    skills: skills.filter((sk) => isSkillSupported(sk, ctx)),
  };
  const repaired = dropFailingBullets(draftDoc, ctx);

  let fallbackRoles = 0;
  const finalSections = repaired.doc.sections.map((sec) => {
    if (sec.bullets.length > 0) return sec;
    const bullets = fallbackBullets(sec.roleId, offered.get(sec.roleId), ctx);
    if (bullets.length > 0) fallbackRoles++;
    return { ...sec, bullets };
  });
  // A role with nothing citable left is omitted rather than shown empty.
  const doc: TailoredResume = {
    ...repaired.doc,
    sections: finalSections.filter((s) => s.bullets.length > 0),
  };
  const report = validateTailoredResume(doc, ctx);
  const factIds = [
    ...new Set([
      ...(doc.summary?.factIds ?? []),
      ...doc.sections.flatMap((s) => s.bullets.flatMap((b) => b.factIds)),
    ]),
  ];
  return {
    doc,
    report,
    dropped: repaired.dropped + skills.length - draftDoc.skills.length,
    fallbackRoles,
    factIds,
  };
}

/** The posting as the tailoring step sees it: S0 data, already reduced to terms. */
export interface TailorPosting {
  readonly title: string;
  readonly company: string | null;
  readonly terms: readonly string[];
}

/**
 * The label a model input carries for evidence that is not a job, and nothing for a job: the input
 * for a person with only jobs stays exactly what it was before T-844.
 */
export function kindLabel(x: { readonly kind?: EvidenceKind | undefined }): {
  kind?: Exclude<EvidenceKind, 'role'>;
} {
  return x.kind === undefined || x.kind === 'role' ? {} : { kind: x.kind };
}

/** Plain input object for the tailorResume route; the gateway validates it against its schema. */
export interface TailorRouteInput {
  /** `kind` is given only when the entry is not a job. */
  readonly roles: {
    id: string;
    title: string;
    employer: string | null;
    kind?: Exclude<EvidenceKind, 'role'>;
  }[];
  readonly facts: { id: string; roleId: string; text: string; tools: string[] }[];
  readonly skills: string[];
  readonly posting: { title: string; company: string | null; terms: string[] };
  readonly voice: { styleHints: string[]; bannedPhrases: string[] };
}

export const MAX_ROUTE_SKILLS = 60;
export const MAX_ROUTE_FACT_CHARS = 400;

/**
 * Builds the route input from a selection. Only selected roles and facts go to the model, so it
 * cannot cite anything else; fact text over the route's cap is left out rather than cut, because a
 * truncated fact could change its meaning.
 */
export function toTailorRouteInput(
  selection: readonly SelectedRole[],
  userSkills: readonly string[],
  posting: TailorPosting,
  voice: { readonly styleHints: readonly string[]; readonly bannedPhrases: readonly string[] },
): TailorRouteInput {
  const facts = selection.flatMap((s) =>
    s.facts
      .filter((f) => f.text.length <= MAX_ROUTE_FACT_CHARS)
      .map((f) => ({
        id: f.id,
        roleId: s.role.id,
        text: f.text,
        tools: [...(f.tools ?? [])].slice(0, 10),
      })),
  );
  const withFacts = new Set(facts.map((f) => f.roleId));
  return {
    roles: selection
      .filter((s) => withFacts.has(s.role.id))
      .map((s) => ({
        id: s.role.id,
        title: s.role.title,
        employer: s.role.employer,
        ...kindLabel(s.role),
      })),
    facts,
    skills: [...new Set(userSkills)].slice(0, MAX_ROUTE_SKILLS),
    posting: { title: posting.title, company: posting.company, terms: [...posting.terms] },
    voice: { styleHints: [...voice.styleHints], bannedPhrases: [...voice.bannedPhrases] },
  };
}
