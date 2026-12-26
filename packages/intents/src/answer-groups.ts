/**
 * Which send-approval answer group covers each intent (T-955, docs/design/T-955.md section 3 and
 * review condition 3). Every taxonomy intent maps to exactly one group, or to 'never' when a send
 * approval cannot cover it (the two certifications, D11). An intent that is not in the taxonomy has
 * no group: the caller treats that as not covered, so the check fails closed. A unit test fails when
 * a taxonomy intent has no entry.
 */
import { intentByKey, TAXONOMY_PARTS } from './taxonomy/index.js';

export type SendAnswerGroup = 'contact' | 'history' | 'eligibility' | 'self_id' | 'consents';
export type SendGroupOrNever = SendAnswerGroup | 'never';

const CONSENT_KEYS: ReadonlySet<string> = new Set([
  'privacy_consent',
  'sms_consent',
  'future_opportunities_consent',
]);

function build(): ReadonlyMap<string, SendGroupOrNever> {
  const map = new Map<string, SendGroupOrNever>();
  const put = (defs: readonly { key: string }[], group: SendGroupOrNever): void => {
    for (const d of defs) map.set(d.key, group);
  };
  put(TAXONOMY_PARTS.identity, 'contact');
  put(TAXONOMY_PARTS.eligibility, 'eligibility');
  put(TAXONOMY_PARTS.eeo, 'self_id');
  put(TAXONOMY_PARTS.compensation, 'history');
  put(TAXONOMY_PARTS.logistics, 'history');
  put(TAXONOMY_PARTS.perCompany, 'history');
  put(TAXONOMY_PARTS.experience, 'history');
  put(TAXONOMY_PARTS.freeText, 'history');
  for (const d of TAXONOMY_PARTS.attestations) {
    map.set(d.key, CONSENT_KEYS.has(d.key) ? 'consents' : 'never');
  }
  return map;
}

const GROUPS = build();

/** The group for an intent key, or null when the key is unknown (not covered). */
export function sendGroupOf(intent: string): SendGroupOrNever | null {
  return GROUPS.get(intent) ?? null;
}

/** True when the intent certifies the application, so no approval covers it (T-955 D11). */
export function certifiesApplication(intent: string): boolean {
  return intentByKey(intent)?.certifies === 'application';
}
