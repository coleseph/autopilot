import { AI_CONSENT_VERSION, currentDisclosure } from '@autopilot/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const s: { consent: unknown; session: unknown } = { consent: null, session: null };
  return s;
});

vi.mock('../lib/ai-consent-api.js', () => ({
  loadAiConsent: () => Promise.resolve(state.consent),
}));
vi.mock('../lib/session.js', () => ({ getSession: () => Promise.resolve(state.session) }));
vi.mock('../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../app/(app)/ai-consent-actions.js', () => ({
  answerConsentAction: () => undefined,
  withdrawConsentAction: () => undefined,
}));

const { ConsentSheet } = await import('./consent-sheet.js');
const { default: PrivacyPage } = await import('../app/(app)/settings/privacy/page.js');

const base = {
  version: AI_CONSENT_VERSION,
  disclosure: currentDisclosure(),
  answer: null,
  answeredVersion: null,
  answeredAt: null,
};
const html = async (el: Promise<React.ReactElement | null>) => {
  const e = await el;
  return e === null ? '' : renderToStaticMarkup(e);
};

describe('the consent sheet and Privacy page (T-924 part 2)', () => {
  beforeEach(() => {
    state.consent = { ok: true, value: base };
    state.session = { aiAsk: true };
  });

  it('shows the sheet to someone who has not answered, returning to Today', async () => {
    const out = await html(ConsentSheet({}));
    expect(out).toContain('Choose how AI is used');
    expect(out).toContain('value="/"');
  });

  it('shows no sheet once answered, only the result notice', async () => {
    state.session = { aiAsk: false };
    const out = await html(ConsentSheet({ searchParams: Promise.resolve({ consent: 'invalid' }) }));
    expect(out).not.toContain('Choose how AI is used');
  });

  it('shows no sheet without a session, and none when the choice cannot load', async () => {
    state.session = null;
    expect(await html(ConsentSheet({}))).not.toContain('Choose how AI is used');
    state.session = { aiAsk: true };
    state.consent = { ok: false, reason: 'unavailable' };
    expect(await html(ConsentSheet({}))).toBe('');
  });

  it('Privacy: unanswered offers both choices; granted offers Turn AI off', async () => {
    const q = Promise.resolve({});
    let out = await html(PrivacyPage({ searchParams: q }));
    expect(out).toContain('Not answered');
    expect(out).toContain('Allow AI');
    state.consent = {
      ok: true,
      value: {
        ...base,
        answer: 'granted',
        answeredVersion: AI_CONSENT_VERSION,
        answeredAt: '2026-12-24T10:00:00.000Z',
      },
    };
    out = await html(PrivacyPage({ searchParams: q }));
    expect(out).toContain('AI is on');
    expect(out).toContain('Turn AI off');
    expect(out).not.toContain('Allow AI');
    state.consent = { ok: true, value: { ...base, answer: 'declined' } };
    expect(await html(PrivacyPage({ searchParams: q }))).toContain('AI is off');
  });

  it('Privacy: shows an error state when the choice cannot load', async () => {
    state.consent = { ok: false, reason: 'unavailable' };
    expect(await html(PrivacyPage({ searchParams: Promise.resolve({}) }))).toContain(
      'Could not load your AI choice',
    );
  });
});
