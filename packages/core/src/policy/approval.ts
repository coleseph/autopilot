/**
 * The send approval check (T-955, docs/design/T-955.md sections 6 and 12). Pure and deterministic:
 * `coversSend` says whether the person's one approval covers this send, and if not, the first reason in
 * a fixed order. It never throws; input that does not parse is not covered (fail closed, as lane.ts).
 *
 * The loader that reads the facts runs in the caller's transaction at send time, with no cache (D8).
 * Nothing here holds an S3 value: the facts carry only whether a risky field has a confirmed answer.
 */
import {
  SEND_DAILY_MAX,
  SendAnswerGroup,
  SendScope,
  type SendApprovalStatus,
} from '@autopilot/contracts';
import { z } from 'zod';

export type SendRefusal =
  | 'no_approval'
  | 'withdrawn'
  | 'outdated_text'
  | 'profile_not_covered'
  | 'company_excluded'
  | 'below_min_fit'
  | 'daily_limit_reached'
  | 'answer_group_not_covered'
  | 'unconfirmed_risky_answer'
  | 'certification_question'
  | 'provenance_not_passed'
  | 'scam_flag'
  | 'duplicate';

/** The stored approval, as the loader reads it. `profileIds` come from the join table (condition 5). */
export interface ApprovalRow {
  readonly approvalId: string;
  readonly status: SendApprovalStatus;
  readonly textVersion: number;
  readonly scope: SendScope;
}

/** One required form field, already mapped to its intent and group by the loader (condition 3). */
const FieldFact = z.strictObject({
  /** null: the mapper could not classify the field, or the intent is not in the taxonomy. */
  group: z.union([SendAnswerGroup, z.literal('never')]).nullable(),
  /** The intent certifies the application (D11). */
  certifies: z.boolean(),
  /** A risky, S2 or S3 intent: it may be sent only from a saved, confirmed answer. */
  risky: z.boolean(),
  /** A saved, confirmed answer exists. Never the value itself. */
  confirmed: z.boolean(),
});

export const SendFacts = z.strictObject({
  profileId: z.uuid(),
  /** The job's company and the company its `duplicate_of` points to, if any. */
  companyIds: z.array(z.uuid()).max(2),
  fit: z.number().min(0).max(100),
  /** The profile's own limits, which only ever tighten the approval. */
  profileDailyCap: z.number().int().min(0).nullable(),
  profileFitThreshold: z.number().min(0).max(100).nullable(),
  /** Sends today (UTC) that carry an approval id, across all profiles. */
  coveredToday: z.number().int().min(0),
  fields: z.array(FieldFact),
  provenancePassed: z.boolean(),
  scamFlag: z.boolean(),
  duplicate: z.boolean(),
});
export type SendFacts = z.infer<typeof SendFacts>;

export type SendCoverage =
  | { readonly covered: true; readonly approvalId: string }
  | { readonly covered: false; readonly reason: SendRefusal };

const no = (reason: SendRefusal): SendCoverage => ({ covered: false, reason });

/**
 * Order of refusals: absent, withdrawn and outdated come first, so those three never depend on the form
 * being readable (design section 6). Then the scope, then the form, then the validators (D12).
 */
export function coversSend(
  approval: ApprovalRow | null,
  facts: unknown,
  currentVersion: number,
): SendCoverage {
  try {
    if (approval === null) return no('no_approval');
    if (approval.status !== 'active') return no('withdrawn');
    if (!Number.isInteger(approval.textVersion) || approval.textVersion < currentVersion) {
      return no('outdated_text');
    }
    const parsed = SendFacts.safeParse(facts);
    const scope = SendScope.safeParse(approval.scope);
    if (!parsed.success || !scope.success) return no('answer_group_not_covered');
    return coverScope(approval.approvalId, scope.data, parsed.data);
  } catch {
    return no('answer_group_not_covered');
  }
}

/** A refusal rule: true means this send is refused for `reason`. Checked in order; the first one wins. */
type Rule = readonly [SendRefusal, (scope: SendScope, f: SendFacts) => boolean];

const RULES: readonly Rule[] = [
  ['profile_not_covered', (s, f) => !s.profileIds.includes(f.profileId)],
  ['company_excluded', (s, f) => f.companyIds.some((id) => s.excludedCompanyIds.includes(id))],
  // The higher floor wins, and the lower limit wins (D5).
  ['below_min_fit', (s, f) => f.fit < Math.max(s.minFit, f.profileFitThreshold ?? 0)],
  [
    'daily_limit_reached',
    (s, f) =>
      f.coveredToday >= Math.min(s.dailyLimit, SEND_DAILY_MAX, f.profileDailyCap ?? SEND_DAILY_MAX),
  ],
  ['certification_question', (_s, f) => f.fields.some((x) => x.certifies || x.group === 'never')],
  [
    'answer_group_not_covered',
    (s, f) => f.fields.some((x) => x.group === null || !s.answerGroups.some((g) => g === x.group)),
  ],
  ['unconfirmed_risky_answer', (_s, f) => f.fields.some((x) => x.risky && !x.confirmed)],
  ['provenance_not_passed', (_s, f) => !f.provenancePassed],
  ['scam_flag', (_s, f) => f.scamFlag],
  ['duplicate', (_s, f) => f.duplicate],
];

function coverScope(approvalId: string, scope: SendScope, f: SendFacts): SendCoverage {
  const refused = RULES.find(([, refuses]) => refuses(scope, f));
  return refused ? no(refused[0]) : { covered: true, approvalId };
}

export type ScopeField =
  'profileIds' | 'dailyLimit' | 'minFit' | 'excludedCompanyIds' | 'answerGroups';

export interface ScopeComparison {
  /** Fields that now cover more than before; each one needs step-up (D6, condition 4). */
  readonly widened: readonly ScopeField[];
  /** Fields that now cover less. */
  readonly narrowed: readonly ScopeField[];
}

/** True when every item of `inner` is in `outer`. */
const subset = (inner: readonly string[], outer: readonly string[]): boolean => {
  const o = new Set(outer);
  return inner.every((x) => o.has(x));
};

/**
 * Compares the stored scope with the next one, field by field and by set, not by size (conditions 4
 * and 8). A field is narrowed only when the new profile set and the new answer groups are each a subset
 * of the stored ones, the new exclusions a superset, the new limit not higher and the new floor not
 * lower. Swapping one profile for another is widening. One function serves the route and the audit
 * event, so the server, not the client, decides what widens.
 */
export function compareScope(stored: SendScope, next: SendScope): ScopeComparison {
  const widened: ScopeField[] = [];
  const narrowed: ScopeField[] = [];
  const set = (
    field: ScopeField,
    a: readonly string[],
    b: readonly string[],
    covers: 'more_is_wider' | 'more_is_narrower',
  ): void => {
    if (subset(a, b) && subset(b, a)) return;
    const narrowing = covers === 'more_is_wider' ? subset(b, a) : subset(a, b);
    (narrowing ? narrowed : widened).push(field);
  };
  set('profileIds', stored.profileIds, next.profileIds, 'more_is_wider');
  set('answerGroups', stored.answerGroups, next.answerGroups, 'more_is_wider');
  set('excludedCompanyIds', stored.excludedCompanyIds, next.excludedCompanyIds, 'more_is_narrower');
  if (next.dailyLimit !== stored.dailyLimit) {
    (next.dailyLimit < stored.dailyLimit ? narrowed : widened).push('dailyLimit');
  }
  if (next.minFit !== stored.minFit) {
    (next.minFit > stored.minFit ? narrowed : widened).push('minFit');
  }
  return { widened, narrowed };
}
