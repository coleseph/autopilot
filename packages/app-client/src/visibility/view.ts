/** Words and a form reader for the visibility screens (T-975). Never echoes the API's own text. */
import type { VisibilityFacts, VisibilitySeen, VisibilityView } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export const FACT_LABEL: Readonly<Record<keyof VisibilityFacts, string>> = {
  skills: 'Skills',
  region: 'Region',
  workModes: 'Remote, hybrid or on site',
  relocationOk: 'Open to moving',
  activeThisMonth: 'Active this month',
};

export const BLOCK_WARNING =
  'Blocking hides you from these companies’ accounts. It lowers the risk and cannot remove it: a recruiter could use another company’s account, or recognise you from your details. Share only what you are comfortable with.';

/** One plain sentence on where visibility stands. */
export function visibilityStatus(
  view: Pick<VisibilityView, 'status' | 'expiresAt' | 'heldReason'>,
): string {
  if (view.status === 'active') {
    const until = view.expiresAt === null ? '' : ` until ${view.expiresAt.slice(0, 10)}`;
    if (view.heldReason === 'too_few_in_group')
      return `On${until}. No employer sees your card yet: too few people share your role and level.`;
    if (view.heldReason === 'incomplete_profile')
      return `On${until}. No employer sees your card yet: your profile is missing a role or level.`;
    return `On${until}. Employers can find your anonymous card.`;
  }
  if (view.status === 'expired')
    return 'Ended. Your card was removed. Turn it on again to be found.';
  if (view.status === 'withdrawn') return 'Off. Your card was removed when you stopped.';
  return 'Off. No employer can find you.';
}

/** The facts ticked on the form. Role and level are always part of the card. */
export function readFacts(form: { get(name: string): unknown }): VisibilityFacts {
  const on = (k: string): boolean => form.get(k) === 'on';
  return {
    skills: on('skills'),
    region: on('region'),
    workModes: on('workModes'),
    relocationOk: on('relocationOk'),
    activeThisMonth: on('activeThisMonth'),
  };
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The ticked block list: `block:<companyId>` fields whose value is the source. */
export function readBlocks(form: {
  entries(): Iterable<[string, unknown]>;
}): { companyId: string; source: 'current_job' | 'past_job' | 'added' }[] {
  const out: { companyId: string; source: 'current_job' | 'past_job' | 'added' }[] = [];
  for (const [k, v] of form.entries()) {
    if (!k.startsWith('block:')) continue;
    const companyId = k.slice(6);
    if (!ID.test(companyId)) continue;
    if (v === 'current_job' || v === 'past_job' || v === 'added')
      out.push({ companyId, source: v });
  }
  return out;
}

/** What a screen shows of the person's state; the save sends it back so an old screen is refused. */
export function seenOf(view: Pick<VisibilityView, 'status' | 'blocks'>): VisibilitySeen {
  return { status: view.status, blockedCompanyIds: view.blocks.map((b) => b.companyId) };
}

const STATUSES = new Set<string>(['off', 'active', 'expired', 'withdrawn']);

/** Hidden form fields for `seenOf`: `seenStatus` and one `seen:<companyId>` per blocked company. */
export function readSeen(form: { entries(): Iterable<[string, unknown]> }): VisibilitySeen | null {
  let status: string | null = null;
  const ids: string[] = [];
  for (const [k, v] of form.entries()) {
    if (k === 'seenStatus' && typeof v === 'string') status = v;
    else if (k.startsWith('seen:') && ID.test(k.slice(5))) ids.push(k.slice(5));
  }
  if (status === null || !STATUSES.has(status)) return null;
  return { status: status as VisibilitySeen['status'], blockedCompanyIds: ids };
}

export const CHANGED_ELSEWHERE_TEXT =
  'This changed somewhere else, so nothing was saved. We reloaded it. Check it and save again.';

export const VISIBILITY_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first.',
  limit_reached: 'That is more than is allowed. Remove some and try again.',
  invalid: 'That did not look right. Check the choices and try again.',
  not_found: 'Visibility is not on, so there is nothing to renew.',
  unavailable: 'This is not available right now. Try again in a minute.',
};
