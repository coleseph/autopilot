/** The two pure rules of the step-fill service (T-754 part 3): where an address is, what is withheld. */
import { neverFillClass } from '@autopilot/ats-core/step';
import type { PersonSendsSystem } from '@autopilot/contracts';
import { intentByKey } from '@autopilot/intents';
import type { StepFillServiceOptions } from './types';

export interface Place {
  readonly system: PersonSendsSystem;
  readonly tenant: string;
  readonly jobRef: string | null;
}

/** https only, no credentials, no port, and a system's own rule says where it is. Otherwise null. */
export function placeOf(raw: string, tenants: StepFillServiceOptions['tenants']): Place | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '')
    return null;
  url.hash = '';
  for (const t of tenants) {
    let at: ReturnType<typeof t.tenantOf>;
    try {
      at = t.tenantOf(url);
    } catch {
      at = null;
    }
    if (at !== null) return { system: t.system, tenant: at.tenant, jobRef: at.job };
  }
  return null;
}

/**
 * Why an answer key is never answered here, or null. S3 by the taxonomy, an unknown key, or a key
 * that is not on the one list of D10 is `sensitive`. An intent the person must choose themselves
 * (attestations and consents), one that certifies the application, or one whose own words read as
 * an ID number, a signature, a certification or a consent is `never_filled`.
 */
export function withheldReason(key: string): 'sensitive' | 'never_filled' | null {
  const def = intentByKey(key);
  if (def === undefined) return 'sensitive';
  if (def.rule === 'user_only' || def.certifies !== undefined) return 'never_filled';
  if (neverFillClass({ label: def.label, name: def.key }) !== null) return 'never_filled';
  if (def.sensitivity === 'S3') return 'sensitive';
  return null;
}
