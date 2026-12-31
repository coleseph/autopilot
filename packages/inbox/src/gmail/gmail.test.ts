import { describe, expect, it } from 'vitest';
import { createGmailApi, createGoogleOAuth, GoogleHttpError, type Fetch } from './google-http.js';
import { applyChange, CATEGORY_LABELS, planLabelChange, undoChange } from './labels.js';
import {
  calendarText,
  decodePart,
  htmlToText,
  MAX_ENCODED,
  MAX_PARTS,
  toEmailMessage,
} from './mime.js';
import { PushRejected, verifyPush } from './push.js';
import {
  GrantRevokedError,
  HistoryGoneError,
  GMAIL_MODIFY_SCOPE,
  UNVERIFIED_USER_CAP,
} from './types.js';
import { PUSH, pushSigner } from './__tests__/push-token.js';

const now = () => Math.floor(Date.now() / 1000);

describe('Pub/Sub push verification (S1, TM-INB-06)', () => {
  const s = pushSigner();
  const ok = (auth: string, body: unknown = s.body('Me@Example.com', '4242')) =>
    verifyPush(auth, body, PUSH, s.jwks, now());

  it('accepts a Google-signed token for our audience and returns the notification', async () => {
    await expect(ok(s.token())).resolves.toEqual({
      emailAddress: 'me@example.com',
      historyId: '4242',
      messageId: '136969346945',
    });
    await expect(
      ok(s.token({ iss: 'accounts.google.com' }), s.body('a@b.example', 7)),
    ).resolves.toMatchObject({ historyId: '7' });
  });

  const reject = async (p: Promise<unknown>, reason: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PushRejected);
    expect((err as PushRejected).reason).toBe(reason);
  };

  it('rejects missing, malformed, unsigned and foreign tokens', async () => {
    await reject(verifyPush(undefined, {}, PUSH, s.jwks, now()), 'missing_token');
    await reject(ok('Bearer abc'), 'missing_token');
    await reject(ok(s.token({}, { alg: 'none' })), 'bad_alg');
    await reject(ok(s.token({}, { alg: 'HS256' })), 'bad_alg');
    await reject(ok(s.token({}, { kid: 'other' })), 'unknown_kid');
    const other = pushSigner();
    await reject(ok(other.token()), 'bad_signature');
    const [h, p] = s.token().slice(7).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p ?? '', 'base64url').toString()), aud: 'x' }),
    ).toString('base64url');
    await reject(
      ok(`Bearer ${h ?? ''}.${forged}.${s.token().split('.')[2] ?? ''}`),
      'bad_signature',
    );
  });

  it('checks issuer, audience, service account, expiry and subscription', async () => {
    await reject(ok(s.token({ iss: 'https://evil.example' })), 'bad_issuer');
    await reject(ok(s.token({ aud: 'https://api.autopilot.test/other' })), 'bad_audience');
    await reject(ok(s.token({ email: 'someone@evil.example' })), 'bad_email');
    await reject(ok(s.token({ email_verified: false })), 'bad_email');
    await reject(ok(s.token({ exp: now() - 120 })), 'expired');
    await reject(ok(s.token({ iat: now() + 600 })), 'expired');
    await reject(
      ok(s.token(), s.body('a@b.example', 1, 'projects/x/subscriptions/y')),
      'bad_subscription',
    );
    await reject(
      ok(s.token(), { message: { data: '!!', messageId: '1' }, subscription: PUSH.subscription }),
      'bad_data',
    );
    await reject(ok(s.token(), s.body('not-an-address', 1)), 'bad_data');
    await reject(ok(s.token(), { nope: true }), 'bad_body');
  });
});

describe('label changes (TM-INB-03, TM-INB-05)', () => {
  it('archives only rejection and auto-ack, and only from the inbox', () => {
    expect(planLabelChange('rejection', 'label_archive', 'L1', ['INBOX', 'UNREAD'])).toEqual({
      add: ['L1'],
      remove: ['INBOX'],
      action: 'label_archive',
    });
    for (const c of ['interview_scheduling', 'assessment_action', 'recruiter_outreach'] as const)
      expect(planLabelChange(c, 'label_archive', 'L1', ['INBOX'])).toEqual({
        add: ['L1'],
        remove: [],
        action: 'label',
      });
  });

  it('never touches verification codes or other mail, and never deletes', () => {
    expect(CATEGORY_LABELS.verification_code).toBeNull();
    expect(planLabelChange('verification_code', 'label_archive', 'L1', ['INBOX']).action).toBe(
      'none',
    );
    expect(planLabelChange('other', 'label', 'L1', ['INBOX']).action).toBe('none');
    for (const c of Object.keys(CATEGORY_LABELS) as (keyof typeof CATEGORY_LABELS)[])
      for (const a of ['none', 'label', 'label_archive'] as const) {
        const change = planLabelChange(c, a, 'L1', ['INBOX']);
        expect([...change.add, ...change.remove].some((l) => l === 'TRASH' || l === 'SPAM')).toBe(
          false,
        );
      }
  });

  it('undo restores exactly what was changed', () => {
    const before = ['INBOX', 'UNREAD'];
    const change = planLabelChange('auto_ack', 'label_archive', 'L9', before);
    const after = applyChange(before, change);
    expect(after).toEqual(['UNREAD', 'L9']);
    expect(undoChange(before, after)).toEqual({ add: ['INBOX'], remove: ['L9'] });
  });
});

describe('MIME', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64url');
  it('prefers text/plain and reads headers', () => {
    const m = toEmailMessage({
      id: 'a1',
      threadId: 'a1',
      labelIds: [],
      payload: {
        headers: [
          { name: 'from', value: 'A <a@b.example>' },
          { name: 'Subject', value: 'Hi' },
          { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass' },
        ],
        parts: [
          { mimeType: 'text/html', body: { data: b64('<p>html</p>') } },
          { mimeType: 'text/plain', body: { data: b64('plain body') } },
        ],
      },
    });
    expect(m).toEqual({
      from: 'A <a@b.example>',
      subject: 'Hi',
      text: 'plain body',
      authenticationResults: ['mx.google.com; dmarc=pass'],
    });
  });
  it('strips HTML (scripts and styles dropped) in linear time', () => {
    expect(
      htmlToText('<style>x{}</style><p>Hello&nbsp;<b>you</b></p><script>bad()</script>'),
    ).toContain('Hello');
    expect(htmlToText('<script>bad()</script>ok')).not.toContain('bad');
    const start = Date.now();
    htmlToText('<'.repeat(200_000) + '<a'.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(1_000);
  });
  it('CO-18: decodes only a bounded prefix of a huge body part, in pure JS', () => {
    const huge = b64('x'.repeat(3 * MAX_ENCODED));
    const out = decodePart(huge);
    expect(out.length).toBeLessThanOrEqual((MAX_ENCODED / 4) * 3);
    expect(out.length).toBeGreaterThan(0);
    expect(decodePart(undefined)).toBe('');
  });
  it('CO-18: walks at most MAX_PARTS parts, so a message with endless parts stays cheap', () => {
    const parts = Array.from({ length: MAX_PARTS + 50 }, (_, i) => ({
      mimeType: i === MAX_PARTS + 10 ? 'text/plain' : 'application/octet-stream',
      body: { data: b64(i === MAX_PARTS + 10 ? 'too late' : 'bin') },
    }));
    const m = toEmailMessage({ id: 'p', threadId: 'p', labelIds: [], payload: { parts } });
    expect(m.text).toBe('');
  });
});

describe('Google HTTP clients', () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchWith =
    (status: number, body: unknown): Fetch =>
    (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    };
  const cfg = { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://app.test/cb' };

  it('asks for gmail.modify only, offline, with PKCE', () => {
    const url = new URL(
      createGoogleOAuth(fetchWith(200, {}), cfg).authorizationUrl({
        state: 's',
        codeChallenge: 'c',
      }),
    );
    expect(url.searchParams.get('scope')).toBe(GMAIL_MODIFY_SCOPE);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(UNVERIFIED_USER_CAP).toBe(100);
  });

  it('maps invalid_grant to GrantRevokedError and validates token responses', async () => {
    const o = createGoogleOAuth(fetchWith(400, { error: 'invalid_grant' }), cfg);
    await expect(o.refresh('r')).rejects.toBeInstanceOf(GrantRevokedError);
    const bad = createGoogleOAuth(fetchWith(200, { access_token: 'short' }), cfg);
    await expect(bad.refresh('r')).rejects.toThrow();
    await expect(createGoogleOAuth(fetchWith(400, {}), cfg).revoke('t')).resolves.toBeUndefined();
    await expect(createGoogleOAuth(fetchWith(503, {}), cfg).revoke('t')).rejects.toBeInstanceOf(
      GoogleHttpError,
    );
  });

  it('maps an expired history id to HistoryGoneError and refuses bad ids', async () => {
    await expect(createGmailApi(fetchWith(404, {})).listHistory('t', '1')).rejects.toBeInstanceOf(
      HistoryGoneError,
    );
    expect(() => createGmailApi(fetchWith(200, {})).getMessage('t', '../x')).toThrow(
      'invalid gmail id',
    );
    calls.length = 0;
    await createGmailApi(fetchWith(200, {})).modifyLabels('t', 'abc', { add: ['L'], remove: [] });
    expect(calls[0]?.url).toBe(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc/modify',
    );
    expect(calls[0]?.init?.redirect).toBe('error');
  });
});

describe('consent disclosure (T-513)', () => {
  it('carries the Limited Use statement and names the AI transfer', async () => {
    const { GMAIL_CONSENT_DISCLOSURE: d, USER_DATA_POLICY_URL } = await import('./disclosure.js');
    expect(d.limitedUse).toContain('Google API Services User Data Policy');
    expect(d.limitedUse).toContain('Limited Use requirements');
    expect(d.points.join(' ')).toMatch(/Anthropic/);
    expect(d.points.join(' ')).toMatch(/never deletes/);
    expect(USER_DATA_POLICY_URL).toMatch(/^https:\/\/developers\.google\.com\//);
  });
});

describe('calendarText (T-847)', () => {
  const b64 = (t: string) => Buffer.from(t).toString('base64url');
  it('finds the inline calendar part at any depth, and nothing when there is none', () => {
    const msg = (payload: object) => ({ id: 'a', threadId: 'a', labelIds: [], payload }) as never;
    expect(
      calendarText(
        msg({
          mimeType: 'multipart/mixed',
          parts: [
            { mimeType: 'text/plain', body: { data: b64('hi') } },
            {
              mimeType: 'multipart/alternative',
              parts: [{ mimeType: 'text/calendar; method=REQUEST', body: { data: b64('x') } }],
            },
          ],
        }),
      ),
    ).toBeNull(); // a parameter in the type is not matched, on purpose: Gmail gives the bare type
    expect(
      calendarText(
        msg({
          mimeType: 'multipart/mixed',
          parts: [{ mimeType: 'text/calendar', body: { data: b64('BEGIN:VCALENDAR') } }],
        }),
      ),
    ).toBe('BEGIN:VCALENDAR');
    expect(calendarText(msg({ mimeType: 'text/plain', body: { data: b64('hi') } }))).toBeNull();
    // An attachment id with no inline data is not fetched.
    expect(calendarText(msg({ mimeType: 'text/calendar', body: { size: 10 } }))).toBeNull();
  });
});
