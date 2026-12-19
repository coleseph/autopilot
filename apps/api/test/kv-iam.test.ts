/** T-709 part 2: the ElastiCache IAM token, checked against an independent SigV4 computation. */
import { createHash, createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IAM_TOKEN_TTL_S, iamTokenProvider } from '../src/auth/kv-iam';
import {
  IAM_RETRY_MS,
  refreshIamAuth,
  refreshOnReconnect,
  startIamRefresh,
} from '../src/auth/kv-valkey';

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

/** A stand-in for the ioredis client: status, stored password, AUTH calls, reconnect events. */
function fakeClient(status = 'ready') {
  const ee = new EventEmitter();
  const auths: string[] = [];
  return {
    ee,
    auths,
    client: {
      options: { password: 't0' as string | undefined },
      status,
      auth: (_u: string, p: string) => {
        auths.push(p);
        return Promise.resolve('OK');
      },
      on: (event: 'reconnecting', listener: () => void) => ee.on(event, listener),
    },
  };
}

describe('startIamRefresh', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a failed refresh with backoff instead of waiting a full interval', async () => {
    vi.useFakeTimers();
    const { client, auths } = fakeClient();
    let n = 0;
    let failing = true;
    const token = () => {
      n += 1;
      return failing
        ? Promise.reject(new Error('no credentials'))
        : Promise.resolve(`t${String(n)}`);
    };
    const stop = startIamRefresh(client, { username: 'api', token, refreshMs: 600_000 });
    await vi.advanceTimersByTimeAsync(600_000); // first tick fails
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(IAM_RETRY_MS[0] ?? 0); // retry after 15 s, fails again
    expect(n).toBe(2);
    failing = false;
    await vi.advanceTimersByTimeAsync(IAM_RETRY_MS[1] ?? 0); // retry after 30 s succeeds
    expect(n).toBe(3);
    expect(client.options.password).toBe('t3');
    expect(auths).toEqual(['t3']);
    await vi.advanceTimersByTimeAsync(IAM_RETRY_MS[2] ?? 0); // back on the normal interval
    expect(n).toBe(3);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(n).toBe(4);
    stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(n).toBe(4);
  });
});

describe('refreshOnReconnect', () => {
  it('after a failed refresh, a reconnect still presents a freshly minted token', async () => {
    const { client, ee, auths } = fakeClient('reconnecting');
    let n = 0;
    let failing = true;
    const token = () => {
      n += 1;
      return failing
        ? Promise.reject(new Error('no credentials'))
        : Promise.resolve(`t${String(n)}`);
    };
    // The periodic refresh failed: the stored token is the old one.
    await expect(refreshIamAuth(client, { username: 'api', token })).rejects.toThrow();
    expect(client.options.password).toBe('t0');
    refreshOnReconnect(client, { username: 'api', token });
    failing = false;
    ee.emit('reconnecting');
    await vi.waitFor(() => {
      expect(client.options.password).toBe('t2');
    });
    // Not ready yet: the reconnect itself sends the stored token, no separate AUTH.
    expect(auths).toEqual([]);
  });
});
