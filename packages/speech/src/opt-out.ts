/**
 * AI services opt-out check (AC 5). Amazon Transcribe may use content to improve its services
 * unless the Organization's AISERVICES_OPT_OUT_POLICY opts out. `verifyAiOptOut` reads the
 * effective policy and answers whether `transcribe` (or `default`) is `optOut`. The workers store
 * the answer daily in system_checks('aws_ai_opt_out'); the voice_practice flag is off without a
 * fresh `ok`.
 */
import {
  DescribeEffectivePolicyCommand,
  type OrganizationsClient,
} from '@aws-sdk/client-organizations';

export type OptOutResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const assignOf = (svc: unknown): string | null => {
  if (typeof svc !== 'object' || svc === null) return null;
  const pol = (svc as Record<string, unknown>)['opt_out_policy'];
  if (typeof pol !== 'object' || pol === null) return null;
  const v = (pol as Record<string, unknown>)['@@assign'];
  return typeof v === 'string' ? v : null;
};

/** Pure: reads the policy document. `transcribe` wins over `default`; anything else is not ok. */
export function evaluateOptOutPolicy(content: string | undefined): OptOutResult {
  if (content === undefined || content === '') return { ok: false, reason: 'no_policy' };
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return { ok: false, reason: 'policy_unreadable' };
  }
  const services =
    typeof doc === 'object' && doc !== null
      ? (doc as Record<string, unknown>)['services']
      : undefined;
  if (typeof services !== 'object' || services === null)
    return { ok: false, reason: 'no_services' };
  const map = services as Record<string, unknown>;
  const value = assignOf(map['transcribe']) ?? assignOf(map['default']);
  if (value === null) return { ok: false, reason: 'transcribe_not_covered' };
  return value === 'optOut' ? { ok: true } : { ok: false, reason: 'opted_in' };
}

export async function verifyAiOptOut(
  client: Pick<OrganizationsClient, 'send'>,
): Promise<OptOutResult> {
  try {
    const res = await client.send(
      new DescribeEffectivePolicyCommand({ PolicyType: 'AISERVICES_OPT_OUT_POLICY' }),
    );
    return evaluateOptOutPolicy(res.EffectivePolicy?.PolicyContent);
  } catch {
    // Not being able to read the policy is a failed check, never an assumed pass.
    return { ok: false, reason: 'check_failed' };
  }
}
