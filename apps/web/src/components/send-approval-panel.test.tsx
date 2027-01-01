/** The send approval card (T-955): status, the fixed wording, the scope form, stop, and the code box. */
import { SEND_APPROVAL_TEXT, type Profile, type SendApprovalView } from '@autopilot/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../app/(app)/settings/sending/actions.js', () => ({
  saveSendApprovalAction: () => undefined,
  sendCodeAction: () => undefined,
  stopSendingAction: () => undefined,
}));
const { SendApprovalPanel } = await import('./send-approval-panel.js');

const P1 = '018f0000-0000-7000-8000-0000000000a1';
const NOW = '2026-12-19T00:00:00.000Z';
const profile = (id: string, name: string): Profile => ({
  id,
  name,
  isDefault: true,
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: NOW,
  titles: [],
  resumeVariants: [],
});
const view = (approval: SendApprovalView['approval'], version = 1): SendApprovalView =>
  ({ version, text: SEND_APPROVAL_TEXT, approval, ask: false }) as unknown as SendApprovalView;
const ACTIVE: NonNullable<SendApprovalView['approval']> = {
  status: 'active',
  textVersion: 1,
  scope: {
    profileIds: [P1],
    dailyLimit: 5,
    minFit: 0,
    excludedCompanyIds: [],
    answerGroups: ['contact'],
  },
  grantedAt: NOW,
  changedAt: NOW,
  withdrawnAt: null,
} as unknown as NonNullable<SendApprovalView['approval']>;
const html = (
  v: SendApprovalView,
  q = {},
  back: '/settings/sending' | '/onboarding' = '/settings/sending',
) =>
  renderToStaticMarkup(
    <SendApprovalPanel view={v} profiles={[profile(P1, 'Main')]} q={q} back={back} />,
  );

describe('Send approval panel (T-955)', () => {
  it('with no approval: you review each one, the wording, the form, and no stop button', () => {
    const page = html(view(null));
    expect(page).toContain('You review each one');
    expect(page).toContain(SEND_APPROVAL_TEXT.title);
    expect(page).toContain('Turn on automatic sending');
    expect(page).toContain('Main');
    expect(page).not.toContain('Stop automatic sending');
  });

  it('T-1010 AC 6: where the daily limit is set, says that applications the person sends count too', () => {
    for (const v of [view(null), view(ACTIVE)]) {
      const label = /<label[^>]*>([^<]*applications a day[^<]*)</u.exec(html(v))?.[1];
      expect(label).toContain('Applications you send yourself count too');
    }
  });

  it('on the onboarding page the grant button says what it does', () => {
    expect(html(view(null), {}, '/onboarding')).toContain('Send for me, within my limits');
  });

  it('when on: shows the agreement, saves changes, and offers stop', () => {
    const page = html(view(ACTIVE));
    expect(page).toContain('Automatic');
    expect(page).toContain('Agreed');
    expect(page).toContain('Save changes');
    expect(page).toContain('Stop automatic sending');
  });

  it('when the wording changed after the person agreed: paused, and asks to read it again', () => {
    const page = html(view(ACTIVE, 2));
    expect(page).toContain('Paused');
    expect(page).toContain('The wording changed after you agreed to it.');
    expect(page).not.toContain('Stop automatic sending');
  });

  it('with a scope carried through the address: shows the code box, not the form', () => {
    const page = html(view(null), {
      stepup: 'grant',
      v: '1',
      p: [P1],
      limit: '5',
      fit: '40',
      g: ['contact'],
    });
    expect(page).toContain('Confirm it is you');
    expect(page).toContain('Send me a code');
    expect(page).not.toContain('Turn on automatic sending');
  });
});
