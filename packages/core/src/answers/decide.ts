/**
 * The answer decision for one form field (T-404 section 4). Pure; holds no values. The resolver
 * order is T-202's; this adds the compose policy, so a risky intent can never reach composition:
 * it is stopped here before the policy is read, and again in the worker (RiskyComposeError).
 */
import { resolveForProfile, type IntentInfo, type ResolverInput } from '../profiles/resolve.js';
import { composePolicy } from './policy.js';
import { parseLengthLimit } from './length.js';
import type { Decision, FieldShape } from './types.js';

export interface DecideInput {
  readonly field: FieldShape;
  /** The matched intent, or null when the matcher found none. */
  readonly intent: (IntentInfo & { readonly reuse: 'global' | 'per_company' }) | null;
  readonly resolver: Omit<ResolverInput, 'intent' | 'canCompose'>;
  /**
   * Whether a stored value can be shaped to the field (fitToField). The caller checks it where the
   * value is readable, so S3 values are never passed through here.
   */
  readonly fits?: (ref: string) => boolean;
}

function unanswered(field: FieldShape, reason: 'unknown_question' | 'not_composable'): Decision {
  return field.required ? { kind: 'needs_you', reason } : { kind: 'skip_optional' };
}

export function decideAnswer(input: DecideInput): Decision {
  const { field, intent } = input;
  if (intent === null) return unanswered(field, 'unknown_question');
  if (intent.reuse === 'per_company') return { kind: 'needs_you', reason: 'per_company' };

  const policy = composePolicy(intent.key);
  const risky =
    intent.risk === 'risky' || intent.sensitivity === 'S2' || intent.sensitivity === 'S3';
  const canCompose = !risky && policy.kind !== 'never';
  const resolution = resolveForProfile({ ...input.resolver, intent, canCompose });

  switch (resolution.kind) {
    case 'account':
    case 'profile_override':
    case 'user_answer':
    case 'pack':
      if (input.fits !== undefined && !input.fits(resolution.ref))
        return { kind: 'needs_you', reason: 'option_unmapped' };
      return { kind: 'stored', resolution };
    case 'needs_you':
      // A required risky or S3 question is never skipped.
      if (risky || field.required) return { kind: 'needs_you', reason: resolution.reason };
      return { kind: 'skip_optional' };
    case 'compose':
      if (risky) return { kind: 'needs_you', reason: 'risky_unconfirmed' };
      if (policy.kind === 'derive') return { kind: 'derive', rule: policy.rule };
      if (policy.kind === 'text' && (field.type === 'text' || field.type === 'long_text'))
        return { kind: 'compose_text', context: policy.context, limit: parseLengthLimit(field) };
      return unanswered(field, 'not_composable');
  }
}
