/**
 * Compose policy per intent (T-404 section 4.2). An intent with no row is `never`. The test in
 * packages/intents checks this table against the taxonomy: every key exists, and no risky, S2, S3
 * or per-company intent has a policy other than `never`.
 */
import type { ComposePolicy } from './types.js';

const NEVER: ComposePolicy = { kind: 'never' };

export const COMPOSE_POLICY: Readonly<Record<string, ComposePolicy>> = {
  years_experience: { kind: 'derive', rule: 'years_experience' },
  current_employer: { kind: 'derive', rule: 'current_employer' },
  current_title: { kind: 'derive', rule: 'current_title' },
  currently_employed: { kind: 'derive', rule: 'currently_employed' },
  has_skill_experience: { kind: 'derive', rule: 'has_skill_experience' },
  why_this_role: { kind: 'text', context: 'facts_and_posting' },
  describe_project: { kind: 'text', context: 'facts' },
};

export function composePolicy(intentKey: string | null): ComposePolicy {
  if (intentKey === null) return NEVER;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- index may be absent
  return COMPOSE_POLICY[intentKey] ?? NEVER;
}
