/**
 * T-965 part 5: behind the load balancer the employer API sees only the employer web task, so the
 * web app signs the visitor's address (T-802's `X-AP-Client`) with the employer key. The API
 * verifies it with the employer keys only: each visitor gets their own sign-in bucket, and an
 * assertion signed with any other key (the candidate web's) is refused and logged.
 */
import { createHmac } from 'node:crypto';
import { CLIENT_ASSERTION_HEADER, clientAssertionInput } from '@autopilot/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { makeEmployerStack, type EmployerStack } from './employer/stack';

const EMPLOYER_KEY = { version: 1, key: new Uint8Array(Buffer.alloc(32, 'e')) };
const CANDIDATE_KEY = { version: 1, key: new Uint8Array(Buffer.alloc(32, 'c')) };
const PATH = '/v1/employer/auth/sign-in';

function assertion(key: typeof EMPLOYER_KEY, ip: string, nowMs: number): string {
  const payload = {
    kid: key.version,
    ip,
    ua: 'test',
    ts: Math.floor(nowMs / 1000),
    m: 'GET',
    p: PATH,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', key.key).update(clientAssertionInput(body)).digest('base64url');
  return `v1.${body}.${mac}`;
}

describe('T-965 part 5: the employer visitor address', () => {
  let stack: EmployerStack;
  afterEach(async () => {
    await stack.app.close();
  });
  const signIn = (key: typeof EMPLOYER_KEY, ip: string) =>
    stack.app.inject({
      method: 'GET',
      url: PATH,
      headers: { [CLIENT_ASSERTION_HEADER]: assertion(key, ip, Date.now()), 'user-agent': 'test' },
    });

  it('gives each signed visitor their own sign-in bucket', async () => {
    stack = await makeEmployerStack(() => ({ clientAssertionKeys: [EMPLOYER_KEY] }));
    for (let i = 0; i < 10; i++)
      expect((await signIn(EMPLOYER_KEY, '203.0.113.7')).statusCode).toBe(200);
    expect((await signIn(EMPLOYER_KEY, '203.0.113.7')).statusCode).toBe(429);
    expect((await signIn(EMPLOYER_KEY, '198.51.100.9')).statusCode).toBe(200);
    expect(stack.warnings.filter((w) => w['event'] === 'client_assertion_rejected')).toEqual([]);
  });

  it('T-965 AC 2: refuses an assertion signed with the candidate web key', async () => {
    stack = await makeEmployerStack(() => ({ clientAssertionKeys: [EMPLOYER_KEY] }));
    const res = await signIn(CANDIDATE_KEY, '203.0.113.7');
    expect(res.statusCode).toBe(200);
    expect(stack.warnings.some((w) => w['event'] === 'client_assertion_rejected')).toBe(true);
    // Refused, so the visitor falls back to the proxy address and shares its bucket.
    for (let i = 0; i < 9; i++) await signIn(CANDIDATE_KEY, `198.51.100.${String(i)}`);
    expect((await signIn(CANDIDATE_KEY, '192.0.2.1')).statusCode).toBe(429);
  });
});

describe('T-965 part 5: the employer API probes', () => {
  it('answers /healthz always and /readyz only while the database answers', async () => {
    let up = true;
    const probe = await makeEmployerStack(() => ({
      data: {
        withEmployerTx: () => Promise.reject(new Error('unused')),
        ping: () => (up ? Promise.resolve() : Promise.reject(new Error('down'))),
      },
    }));
    expect((await probe.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    expect((await probe.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    up = false;
    const down = await probe.app.inject({ method: 'GET', url: '/readyz' });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ ok: false });
    expect((await probe.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await probe.app.close();
  });
});
