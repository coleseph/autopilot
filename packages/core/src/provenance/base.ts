/**
 * The first resume, put together by code (T-741 part 2, docs/design/T-741.md D9). There is no
 * posting yet, so no model has anything to add: each line is the text of one confirmed fact with
 * that fact's id, under the entry it belongs to, with the entry's header copied as stored. There is
 * no summary. The result is validated like any tailored resume; a line with a blocking issue is
 * left out and listed, and the document is given out only when its report is ok.
 */
import { normalizeLoose } from '../experience/normalize.js';
import { MAX_BULLETS_PER_SECTION, validateTailoredResume } from './validate.js';
import type {
  CitableFact,
  ProvenanceContext,
  ProvenanceIssueCode,
  ProvenanceReport,
  SourceRole,
  TailoredResume,
  TailoredSection,
} from './types.js';

export interface BaseResumeInput {
  /** In the order they print: jobs first, then newest first (loadEvidence). */
  readonly roles: readonly SourceRole[];
  /** Only facts the person confirmed and did not mark never-use (loadEvidence). */
  readonly facts: readonly CitableFact[];
  readonly skills: readonly string[];
}

export interface LeftOutLine {
  readonly factId: string;
  readonly code: ProvenanceIssueCode;
}

export interface BaseResume {
  readonly doc: TailoredResume;
  readonly report: ProvenanceReport;
  /** Facts that did not become a line, with the first blocking reason. Never fact text. */
  readonly leftOut: readonly LeftOutLine[];
}

const NO_TERMS: Pick<ProvenanceContext, 'postingTerms' | 'bannedPhrases'> = {
  postingTerms: [],
  bannedPhrases: [],
};

function sectionFor(role: SourceRole, facts: readonly CitableFact[]): TailoredSection {
  return {
    roleId: role.id,
    header: {
      title: role.title,
      employer: role.employer,
      startDate: role.startDate,
      endDate: role.endDate,
      isCurrent: role.isCurrent,
      kind: role.kind,
    },
    bullets: facts.map((f) => ({ text: f.text, factIds: [f.id] })),
  };
}

/** The person's own skills, then tools that the shown facts name, once each. */
function skillsFor(own: readonly string[], shown: readonly CitableFact[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of [...own, ...shown.flatMap((f) => f.tools ?? [])]) {
    const key = normalizeLoose(s);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

/** Facts by entry, in print order; entries with no fact print nothing. */
function groupFacts(input: BaseResumeInput): { role: SourceRole; facts: CitableFact[] }[] {
  const knownRoles = new Set(input.roles.map((r) => r.id));
  const known = input.facts.filter((f) => knownRoles.has(f.itemId));
  return input.roles
    .map((role) => ({ role, facts: known.filter((f) => f.itemId === role.id) }))
    .filter((g) => g.facts.length > 0);
}

function build(
  groups: readonly { role: SourceRole; facts: readonly CitableFact[] }[],
  own: readonly string[],
): TailoredResume {
  return {
    summary: null,
    sections: groups.map((g) => sectionFor(g.role, g.facts)),
    skills: skillsFor(
      own,
      groups.flatMap((g) => g.facts),
    ),
  };
}

const BULLET_PATH = /^sections\[(\d+)\]\.bullets\[(\d+)\]$/u;

export function composeBaseResume(input: BaseResumeInput): BaseResume {
  const ctx: ProvenanceContext = {
    facts: input.facts,
    roles: input.roles,
    userSkills: input.skills,
    ...NO_TERMS,
  };
  const leftOut: LeftOutLine[] = [];
  // A section holds at most MAX_BULLETS_PER_SECTION lines; the rest are listed, not cut silently.
  let groups = groupFacts(input).map((g) => {
    for (const f of g.facts.slice(MAX_BULLETS_PER_SECTION))
      leftOut.push({ factId: f.id, code: 'too_long' });
    return { role: g.role, facts: g.facts.slice(0, MAX_BULLETS_PER_SECTION) };
  });

  const first = validateTailoredResume(build(groups, input.skills), ctx);
  const bad = new Map<string, ProvenanceIssueCode>();
  for (const issue of first.issues) {
    if (issue.severity !== 'block') continue;
    const m = BULLET_PATH.exec(issue.path);
    const fact = m === null ? undefined : groups[Number(m[1])]?.facts[Number(m[2])];
    if (fact !== undefined && !bad.has(fact.id)) bad.set(fact.id, issue.code);
  }
  if (bad.size > 0) {
    for (const [factId, code] of bad) leftOut.push({ factId, code });
    groups = groups
      .map((g) => ({ role: g.role, facts: g.facts.filter((f) => !bad.has(f.id)) }))
      .filter((g) => g.facts.length > 0);
  }
  const doc = build(groups, input.skills);
  return { doc, report: validateTailoredResume(doc, ctx), leftOut };
}
