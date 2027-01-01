/**
 * A step spec for our own saved form (`form.html` next to this file), served on loopback by the
 * tests. It stands in for an adapter until SmartRecruiters and Workable get theirs (T-754 parts 5
 * and 6). It is not a copy of any employer's page.
 */
import type { StepField, StepSpec } from '@autopilot/ats-core/step';

const KEYS: Readonly<Record<string, string>> = {
  first_name: 'contact.first_name',
  email: 'contact.email',
  phone: 'contact.phone',
  country: 'contact.country',
  work_auth: 'work.authorized',
  resume: 'file.resume',
  ssn: 'trap.id_number',
  terms: 'trap.consent',
  via_link: 'trap.inside_link',
};

export const fixtureSpec: StepSpec = {
  system: 'smartrecruiters',
  tenantOf(url: URL) {
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') return null;
    const [root, tenant, job] = url.pathname.split('/').filter((p) => p !== '');
    if (root !== 'step-fixture' || tenant === undefined) return null;
    return { tenant, job: job ?? null };
  },
  pageKind(snap) {
    if (snap.headings.includes('Application received')) return 'confirmation';
    return snap.headings.some((h) => h.startsWith('Step ')) ? 'form_step' : null;
  },
  stepId: (snap) => snap.headings.find((h) => h.startsWith('Step ')) ?? '',
  keyFor(field: StepField) {
    const key = KEYS[field.name];
    if (key === undefined) return null;
    if (key === 'work.authorized' || key === 'trap.inside_link')
      return { key, vocabulary: { yes: ['Yes'], no: ['No'] } };
    if (key === 'contact.country') return { key, vocabulary: { US: ['United States'] } };
    return { key };
  },
  movesOn: (field) => field.name === 'quick_apply',
};
