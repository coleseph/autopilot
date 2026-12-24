/**
 * T-902: the hand-off page in the browser. The fragment is read once by known keys only and
 * removed from history; each step renders a fixed screen; sign-in and return are full navigations.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HandoffStep } from './actions.js';

vi.mock('./actions.js', () => ({
  approvePairAction: vi.fn(),
  codeStepUpAction: vi.fn(),
  codeVerifyStepUpAction: vi.fn(),
  completeStepUpAction: vi.fn(),
  declineAction: vi.fn(),
  openHandoffAction: vi.fn(),
  passkeyStepUpAction: vi.fn(),
}));
vi.mock('../../components/sign-out-button.js', () => ({ SignOutButton: () => 'SIGN-OUT' }));

const { follow, HandoffEntry, HandoffView, readFragment } = await import('./handoff-client.js');

const PARAMS = { redirect_uri: 'https://app.autopilot.test/m/callback', state: 's' };
const noop = () => undefined;

function page(hash: string) {
  const replaced: string[] = [];
  const assigned: string[] = [];
  const win = {
    location: {
      hash,
      pathname: '/m/pair',
      assign: (url: string) => {
        assigned.push(url);
      },
    },
    history: {
      replaceState: (_d: null, _u: string, url: string) => {
        replaced.push(url);
      },
    },
  };
  return { win, replaced, assigned };
}

const view = (kind: 'pair' | 'step-up', step: HandoffStep | null, missing = false) =>
  renderToStaticMarkup(
    <HandoffView
      kind={kind}
      view={
        missing ? { kind: 'missing' } : step === null ? { kind: 'loading' } : { kind: 'step', step }
      }
      params={PARAMS}
      busy={false}
      run={noop}
    />,
  );

describe('T-902 reading the fragment', () => {
  it('takes only the known keys and removes the request from the address bar and history', () => {
    const p = page('#redirect_uri=https%3A%2F%2Fa.test%2Fm%2Fcallback&state=s&__proto__=x&evil=1');
    expect(readFragment(p.win)).toEqual({ redirect_uri: 'https://a.test/m/callback', state: 's' });
    expect(p.replaced).toEqual(['/m/pair']);
  });

  it('no fragment: nothing to read and history is left alone', () => {
    const p = page('');
    expect(readFragment(p.win)).toBeNull();
    expect(p.replaced).toEqual([]);
  });
});

describe('T-902 following a step', () => {
  it('sign-in and return are full navigations; other steps stay on the page', () => {
    const p = page('');
    follow({ status: 'sign_in', to: '/auth/login?flow=mobile' }, p.win);
    follow(
      { status: 'return', url: 'https://app.autopilot.test/m/callback#code=c&state=s' },
      p.win,
    );
    follow({ status: 'ready', deviceLabel: null }, p.win);
    follow({ status: 'error', reason: 'invalid' }, p.win);
    expect(p.assigned).toEqual([
      '/auth/login?flow=mobile',
      'https://app.autopilot.test/m/callback#code=c&state=s',
    ]);
  });
});

describe('T-902 hand-off screens', () => {
  it('the first render only checks, before any action answers', () => {
    expect(renderToStaticMarkup(<HandoffEntry kind="pair" />)).toContain('Checking…');
    expect(view('pair', null)).toContain('Checking…');
  });

  it('with no request it says to open the page from the app', () => {
    expect(view('pair', null, true)).toContain('Open this from the Autopilot app');
  });

  it('sign-in and return show only a status line, never the code', () => {
    expect(view('pair', { status: 'sign_in', to: '/auth/login' })).toContain('Signing in…');
    const back = view('pair', { status: 'return', url: 'https://a.test/m/callback#code=SECRET' });
    expect(back).toContain('Going back to the app…');
    expect(back).not.toContain('SECRET');
  });

  it.each(['invalid', 'link_pending'])('a %s request cannot continue', (reason) => {
    const html = view('step-up', { status: 'error', reason });
    expect(html).toContain('This can&#x27;t continue');
    expect(html).not.toContain('Confirm it is you');
  });

  it('pairing: the warning, the suggested name and both choices', () => {
    const html = view('pair', { status: 'ready', deviceLabel: 'Pixel 9' });
    expect(html).toContain('Connect the Autopilot app');
    expect(html).toContain('Only continue if you just chose');
    expect(html).toContain('value="Pixel 9"');
    expect(html).toContain('Connect this phone');
    expect(html).toContain('Don&#x27;t connect');
    expect(html).toContain('SIGN-OUT');
    expect(html).not.toContain('role="alert"');
    expect(view('pair', { status: 'ready', deviceLabel: null })).toContain('value="My phone"');
  });

  it('pairing: a refusal shows its plain text as an alert above the form', () => {
    const html = view('pair', { status: 'error', reason: 'rate_limited' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Connect this phone');
  });

  it('step-up: the three ways to confirm, then the code form for a challenge', () => {
    const choices = view('step-up', { status: 'ready', deviceLabel: null });
    for (const label of ['Continue', 'Use a passkey', 'Use an authenticator code', 'Cancel'])
      expect(choices).toContain(label);
    const code = view('step-up', { status: 'code', challengeId: 'ch_1' });
    expect(code).toContain('autoComplete="one-time-code"');
    expect(code).toContain('Code from your authenticator app');
    expect(code).not.toContain('Use a passkey');
  });
});
