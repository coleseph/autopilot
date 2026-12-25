import { describe, expect, it } from 'vitest';
import {
  awsSubjectToken,
  createGoogleAccessTokens,
  fetchGoogleTransport,
  GoogleAuthError,
  signV4,
  type GoogleRequest,
  type GoogleTransport,
} from './google-federation.js';

// AWS's published SigV4 test-suite request "get-vanilla" (documented example credentials). Its canonical
// request hashes to the published string-to-sign hash bb579772...7e63; the signature below is that
// string signed with the documented derivation, computed independently with node:crypto.
const EXAMPLE = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEi/K7MDENG+bPxRfiCYEXAMPLEKEY',
};
const AUDIENCE =
  '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/autopilot-aws/providers/autopilot-workers';
const SA = 'fcm-sender@autopilot-test.iam.gserviceaccount.com';
const T0 = new Date('2026-12-25T06:00:00Z');

describe('SigV4 (T-934 federation)', () => {
  it('signs the AWS get-vanilla request as the documented derivation does', () => {
    const out = signV4({
      method: 'GET',
      host: 'example.amazonaws.com',
      path: '/',
      query: '',
      headers: {},
      region: 'us-east-1',
      service: 'service',
      credentials: EXAMPLE,
      date: new Date('2015-08-30T12:36:00Z'),
    });
    expect(out['Authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=545573866266e2ce1339b9d91ffcb62384b909b5597d5340e06b292919083663',
    );
  });

  it('builds the subject token Google replays against STS, session token and audience signed', () => {
    const token = awsSubjectToken(
      { ...EXAMPLE, sessionToken: 'session-token-value' },
      'us-east-1',
      AUDIENCE,
      T0,
    );
    const parsed = JSON.parse(decodeURIComponent(token)) as {
      url: string;
      method: string;
      headers: { key: string; value: string }[];
    };
    expect(parsed.method).toBe('POST');
    expect(parsed.url).toBe(
      'https://sts.us-east-1.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15',
    );
    const byKey = Object.fromEntries(parsed.headers.map((h) => [h.key, h.value]));
    expect(byKey['x-goog-cloud-target-resource']).toBe(AUDIENCE);
    expect(byKey['x-amz-security-token']).toBe('session-token-value');
    expect(byKey['Authorization']).toContain(
      'SignedHeaders=host;x-amz-date;x-amz-security-token;x-goog-cloud-target-resource',
    );
    expect(byKey['Authorization']).toContain('/20261225/us-east-1/sts/aws4_request');
  });
});

function harness(script: ((r: GoogleRequest) => { status: number; body: unknown })[]) {
  const requests: GoogleRequest[] = [];
  let clock = T0.getTime();
  const transport: GoogleTransport = (r) => {
    requests.push(r);
    const next = script.shift();
    if (next === undefined) throw new Error('unexpected request');
    return Promise.resolve(next(r));
  };
  const tokens = createGoogleAccessTokens({
    transport,
    credentials: () => Promise.resolve({ ...EXAMPLE, sessionToken: 'st' }),
    region: 'us-east-1',
    audience: AUDIENCE,
    serviceAccount: SA,
    now: () => new Date(clock),
  });
  return { tokens, requests, advance: (ms: number) => (clock += ms) };
}
const ok = (accessToken: string, minutes: number) => [
  () => ({ status: 200, body: { access_token: 'federated' } }),
  () => ({
    status: 200,
    body: { accessToken, expireTime: new Date(T0.getTime() + minutes * 60_000).toISOString() },
  }),
];

describe('Google access tokens from the AWS role', () => {
  it('exchanges in two steps against the pinned hosts, scoped to firebase.messaging', async () => {
    const h = harness(ok('access-1', 60));
    expect(await h.tokens.get()).toBe('access-1');
    expect(h.requests.map((r) => new URL(r.url).host)).toEqual([
      'sts.googleapis.com',
      'iamcredentials.googleapis.com',
    ]);
    const form = new URLSearchParams(h.requests[0]?.body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:token-exchange');
    expect(form.get('audience')).toBe(AUDIENCE);
    expect(form.get('subject_token_type')).toBe('urn:ietf:params:aws:token-type:aws4_request');
    expect(h.requests[1]?.url).toBe(
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:generateAccessToken`,
    );
    expect(h.requests[1]?.headers['authorization']).toBe('Bearer federated');
    expect(JSON.parse(h.requests[1]?.body ?? '{}')).toEqual({
      scope: ['https://www.googleapis.com/auth/firebase.messaging'],
      lifetime: '3600s',
    });
  });

  it('caches until five minutes before expiry, shares one exchange, and drops on demand', async () => {
    const h = harness([...ok('a1', 60), ...ok('a2', 120)]);
    const [x, y] = await Promise.all([h.tokens.get(), h.tokens.get()]);
    expect([x, y]).toEqual(['a1', 'a1']);
    expect(h.requests).toHaveLength(2);
    h.advance(54 * 60_000);
    expect(await h.tokens.get()).toBe('a1');
    expect(h.requests).toHaveLength(2);
    h.advance(2 * 60_000);
    expect(await h.tokens.get()).toBe('a2');
    expect(h.requests).toHaveLength(4);
  });

  it('forgets the token when asked to drop it', async () => {
    const h = harness([...ok('a1', 60), ...ok('a2', 60)]);
    await h.tokens.get();
    h.tokens.drop();
    expect(await h.tokens.get()).toBe('a2');
  });

  it('reports a refusal with the status and Google’s short code, never a body', async () => {
    const h = harness([
      () => ({
        status: 400,
        body: { error: 'invalid_grant', error_description: 'secret-looking detail ya29.abc' },
      }),
    ]);
    const err = await h.tokens.get().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleAuthError);
    expect((err as GoogleAuthError).message).toBe(
      'Google sts refused the exchange: 400 invalid_grant',
    );
    expect((err as Error).message).not.toContain('ya29');
    const h2 = harness([
      () => ({ status: 200, body: { access_token: 'f' } }),
      () => ({ status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'x@y' } } }),
    ]);
    await expect(h2.tokens.get()).rejects.toThrow(
      'Google iam refused the exchange: 403 PERMISSION_DENIED',
    );
  });

  it('refuses a malformed audience, service account or region at construction', () => {
    const base = {
      transport: () => Promise.resolve({ status: 200, body: null }),
      credentials: () => Promise.resolve(EXAMPLE),
      region: 'us-east-1',
      audience: AUDIENCE,
      serviceAccount: SA,
    };
    expect(() =>
      createGoogleAccessTokens({ ...base, audience: 'https://evil.example/' }),
    ).toThrow();
    expect(() => createGoogleAccessTokens({ ...base, serviceAccount: 'a@evil.example' })).toThrow();
    expect(() => createGoogleAccessTokens({ ...base, region: 'us-east-1/../x' })).toThrow();
  });

  it('the fetch transport refuses any host that is not a pinned Google host', async () => {
    const t = fetchGoogleTransport();
    for (const url of [
      'https://evil.example/v1/token',
      'http://sts.googleapis.com/v1/token',
      'https://sts.googleapis.com.evil.example/v1/token',
    ])
      await expect(t({ url, headers: {}, body: '', timeoutMs: 100 })).rejects.toThrow(
        'pinned Google host',
      );
  });
});
