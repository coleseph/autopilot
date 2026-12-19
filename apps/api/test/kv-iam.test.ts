/** T-709 part 2: the ElastiCache IAM token, checked against an independent SigV4 computation. */
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { IAM_TOKEN_TTL_S, iamTokenProvider } from '../src/auth/kv-iam';
import { refreshIamAuth } from '../src/auth/kv-valkey';

const creds = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
};
const at = new Date('2026-12-19T12:34:56Z');
const enc = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();

describe('iamTokenProvider', () => {
  it('presigns connect for the serverless cache and user, 15 minutes, host signed', async () => {
    const token = await iamTokenProvider({
      cacheName: 'Autopilot-Dev-KV',
      userId: 'autopilot-dev-api',
      region: 'us-east-1',
      credentials: () => Promise.resolve(creds),
      now: () => at,
    })();
    const [host, qs = ''] = token.split('/?');
    expect(host).toBe('autopilot-dev-kv');
    const q = new URLSearchParams(qs);
    expect(q.get('Action')).toBe('connect');
    expect(q.get('User')).toBe('autopilot-dev-api');
    expect(q.get('ResourceType')).toBe('ServerlessCache');
    expect(q.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(q.get('X-Amz-Credential')).toBe(
      'AKIDEXAMPLE/20261219/us-east-1/elasticache/aws4_request',
    );
    expect(q.get('X-Amz-Date')).toBe('20261219T123456Z');
    expect(q.get('X-Amz-Expires')).toBe(String(IAM_TOKEN_TTL_S));
    expect(q.get('X-Amz-SignedHeaders')).toBe('host');

    // Recompute the signature from the SigV4 spec, independently of the signer.
    const params = [...q.entries()].filter(([k]) => k !== 'X-Amz-Signature');
    const canonicalQuery = params
      .map(([k, v]) => [enc(k), enc(v)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const canonical = [
      'GET',
      '/',
      canonicalQuery,
      `host:${host ?? ''}\n`,
      'host',
      createHash('sha256').update('').digest('hex'),
    ].join('\n');
    const scope = '20261219/us-east-1/elasticache/aws4_request';
    const toSign = [
      'AWS4-HMAC-SHA256',
      '20261219T123456Z',
      scope,
      createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    let key = hmac(`AWS4${creds.secretAccessKey}`, '20261219');
    for (const part of ['us-east-1', 'elasticache', 'aws4_request']) key = hmac(key, part);
    expect(q.get('X-Amz-Signature')).toBe(hmac(key, toSign).toString('hex'));
  });

  it('mints a fresh token per call', async () => {
    let t = at.getTime();
    const mint = iamTokenProvider({
      cacheName: 'c',
      userId: 'u',
      region: 'us-east-1',
      credentials: () => Promise.resolve(creds),
      now: () => new Date((t += 60_000)),
    });
    expect(await mint()).not.toBe(await mint());
  });
});

describe('refreshIamAuth', () => {
  it('stores the new token for reconnects and re-authenticates a ready connection', async () => {
    const calls: string[][] = [];
    const client = {
      options: { password: 'old' as string | undefined },
      status: 'ready',
      auth: (u: string, p: string) => {
        calls.push([u, p]);
        return Promise.resolve('OK');
      },
    };
    await refreshIamAuth(client, { username: 'api', token: () => Promise.resolve('new') });
    expect(client.options.password).toBe('new');
    expect(calls).toEqual([['api', 'new']]);
    // While reconnecting, only the stored password changes; the reconnect sends it.
    const down = { ...client, status: 'reconnecting' };
    await refreshIamAuth(down, { username: 'api', token: () => Promise.resolve('newer') });
    expect(down.options.password).toBe('newer');
    expect(calls).toHaveLength(1);
  });
});
