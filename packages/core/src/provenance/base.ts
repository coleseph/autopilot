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
  return [...own, ...shown.flatMap((f) => f.tools ?? [])].filter((s) => {
    const key = normalizeLoose(s);
    if (key === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type Group = { readonly role: SourceRole; readonly facts: readonly CitableFact[] };

/** Facts by entry, in print order; entries with no fact print nothing. */
const groupFacts = (input: BaseResumeInput): Group[] =>
  input.roles
    .map((role) => ({ role, facts: input.facts.filter((f) => f.itemId === role.id) }))
    .filter((g) => g.facts.length > 0);

function build(groups: readonly Group[], own: readonly string[]): TailoredResume {
  return {
    summary: null,
    sections: groups.map((g) => sectionFor(g.role, g.facts)),
    skills: skillsFor(
      own,
      groups.flatMap((g) => g.facts),
    ),
  };
}

export function composeBaseResume(input: BaseResumeInput): BaseResume {
  const ctx: ProvenanceContext = {
    facts: input.facts,
    roles: input.roles,
    userSkills: input.skills,
    postingTerms: [],
    bannedPhrases: [],
  };
  const leftOut: LeftOutLine[] = [];
  const kept: Group[] = [];
  for (const g of groupFacts(input)) {
    const lines: CitableFact[] = [];
    for (const fact of g.facts) {
      // Each line is checked on its own, so one bad line never costs the others.
      const alone = validateTailoredResume(build([{ role: g.role, facts: [fact] }], []), ctx);
      const code = alone.issues.filter((i) => i.severity === 'block')[0]?.code;
      // A section holds at most MAX_BULLETS_PER_SECTION lines; the rest are listed, not cut silently.
      if (code === undefined && lines.length >= MAX_BULLETS_PER_SECTION)
        leftOut.push({ factId: fact.id, code: 'too_long' });
      else if (code === undefined) lines.push(fact);
      else leftOut.push({ factId: fact.id, code });
    }
    if (lines.length > 0) kept.push({ role: g.role, facts: lines });
  }
  const doc = build(kept, input.skills);
  return { doc, report: validateTailoredResume(doc, ctx), leftOut };
}
