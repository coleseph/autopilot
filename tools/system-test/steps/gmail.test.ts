import { describe, expect, it } from 'vitest';
import type { Api } from '../session.js';
import { VENDOR_SENDER_DOMAINS } from '../../../packages/inbox/src/outcomes/match.js';
import {
  ATS_MAIL_DOMAIN,
  connectGmail,
  GMAIL_MODIFY_SCOPE,
  parseConsentUrl,
  type GmailFixture,
} from './gmail.js';

const consent = (over: Record<string, string> = {}): string => {
  const q = new URLSearchParams({
    state: 'abcdefghijklmnopqrstuvwxyz012345',
    scope: GMAIL_MODIFY_SCOPE,
    code_challenge: 'x'.repeat(43),
    code_challenge_method: 'S256',
    redirect_uri: 'http://localhost:3000/settings/inbox/callback',
    ...over,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
};

describe('T-728 step 7: Gmail consent URL', () => {
  it('accepts gmail.modify alone with PKCE S256 and a state', () => {
    expect(parseConsentUrl(consent())).toMatchObject({
      state: 'abcdefghijklmnopqrstuvwxyz012345',
      codeChallengeMethod: 'S256',
    });
  });

  it('refuses a wider scope, plain PKCE or a missing state', () => {
    expect(() =>
      parseConsentUrl(consent({ scope: `${GMAIL_MODIFY_SCOPE} https://mail.google.com/` })),
    ).toThrow(/only gmail.modify/);
    expect(() => parseConsentUrl(consent({ code_challenge_method: 'plain' }))).toThrow(/S256/);
    expect(() => parseConsentUrl(consent({ state: '' }))).toThrow(/state/);
  });
});

function fakes(opts: { exchanges: boolean; replayAccepted: boolean }) {
  const grants = { authorizationCode: 0, refresh: 0 };
  const seen: string[] = [];
  const gmail: GmailFixture = {
    addMessage: () => ({ id: 'm1' }),
    labelsOf: () => [],
    grants,
  };
  const api = {
    inbox: {
      gmail_connect_start: () => Promise.resolve({ url: consent() }),
      gmail_connect_complete: (a: { body: { state: string } }) => {
        seen.push(a.body.state);
        if (seen.length === 1) {
          if (opts.exchanges) grants.authorizationCode += 1;
          return Promise.resolve({ status: 'active' });
        }
        return opts.replayAccepted
          ? Promise.resolve({ status: 'active' })
          : Promise.reject(new Error('forbidden'));
      },
    },
  } as unknown as Api;
  return { api, gmail, seen };
}

describe('T-728 step 7: connectGmail', () => {
  it('hands the state back once, sees the code exchanged, and a replay refused', async () => {
    const { api, gmail, seen } = fakes({ exchanges: true, replayAccepted: false });
    const out = await connectGmail(api, gmail);
    expect(out.status).toBe('active');
    expect(seen).toEqual(['abcdefghijklmnopqrstuvwxyz012345', 'abcdefghijklmnopqrstuvwxyz012345']);
  });

  it('fails when the API never called the token endpoint', async () => {
    const { api, gmail } = fakes({ exchanges: false, replayAccepted: false });
    await expect(connectGmail(api, gmail)).rejects.toThrow(/fixture token endpoint/);
  });

  it('fails when a replayed state is accepted', async () => {
    const { api, gmail } = fakes({ exchanges: true, replayAccepted: true });
    await expect(connectGmail(api, gmail)).rejects.toThrow(/replayed/);
  });
});

describe('step 7b mail domains', () => {
  it('sends from a domain the linker trusts for each vendor we apply through', () => {
    expect(Object.keys(ATS_MAIL_DOMAIN).sort()).toEqual(Object.keys(VENDOR_SENDER_DOMAINS).sort());
    for (const [vendor, domain] of Object.entries(ATS_MAIL_DOMAIN))
      expect(VENDOR_SENDER_DOMAINS[vendor]).toContain(domain);
  });
});
