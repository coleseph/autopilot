/**
 * T-510: evidence tests for ASVS encoding, deserialization and response requirements (T-108) that no
 * earlier test exercised directly. Each title names the requirement it evidences.
 */
import { describe, expect, it } from 'vitest';
import { as, R1, testApp, USER_A } from './helpers';

const R1_LAST = R1.slice(-1);
const R1_HEAD = R1.slice(0, -1);
const hex = (c: string) => c.charCodeAt(0).toString(16);

describe('T-510 ASVS API platform evidence', () => {
  it('T-510: test for ASVS V1.1.1 a path is percent-decoded exactly once, before validation', async () => {
    const app = await testApp();
    // One level of encoding decodes to the real id.
    const once = await app.inject({
      url: `/v1/widgets/${R1_HEAD}%${hex(R1_LAST)}`,
      headers: as(USER_A),
    });
    expect(once.statusCode).toBe(200);
    expect(once.json<{ id: string }>().id).toBe(R1);
    // Two levels decode once to a literal '%3x', which the id schema refuses: no second decode.
    const twice = await app.inject({
      url: `/v1/widgets/${R1_HEAD}%25${hex(R1_LAST)}`,
      headers: as(USER_A),
    });
    expect(twice.statusCode).toBe(400);
    // A body string is never URL-decoded at all.
    const body = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'content-type': 'application/json' },
      payload: JSON.stringify({ name: '%2541 %3Cb%3E' }),
    });
    expect(body.json<{ name: string }>().name).toBe('%2541 %3Cb%3E');
  });

  it('T-510: test for ASVS V4.1.1 every JSON response, errors included, is application/json with charset utf-8', async () => {
    const app = await testApp();
    const responses = [
      await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_A) }),
      await app.inject({ url: '/v1/widgets' }), // 401
      await app.inject({ url: '/v1/widgets/not-an-id', headers: as(USER_A) }), // 400
      await app.inject({ url: '/nope' }), // 404
      await app.inject({
        method: 'POST',
        url: '/v1/widgets',
        headers: { ...as(USER_A), 'content-type': 'text/plain' },
        payload: 'x',
      }), // 415
    ];
    expect(responses.map((r) => r.statusCode)).toEqual([200, 401, 400, 404, 415]);
    for (const r of responses) {
      expect(r.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(() => JSON.parse(r.body) as unknown).not.toThrow();
    }
  });

  it('T-510: test for ASVS V15.3.6 and V1.5.2 a body carrying __proto__ or constructor.prototype is refused and pollutes nothing', async () => {
    const app = await testApp();
    for (const payload of [
      '{"name":"x","__proto__":{"polluted":true}}',
      '{"name":"x","constructor":{"prototype":{"polluted":true}}}',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/widgets',
        headers: { ...as(USER_A), 'content-type': 'application/json' },
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
  it('T-510: test for ASVS V13.4.3 and V13.4.1 the API lists no directories and serves no files', async () => {
    const app = await testApp();
    for (const url of ['/', '/v1', '/v1/', '/.git/config', '/.git/', '/package.json', '/src/']) {
      const res = await app.inject({ url });
      expect(res.statusCode, url).toBe(404);
      expect(res.headers['content-type'], url).toBe('application/json; charset=utf-8');
      expect(res.body, url).not.toMatch(/Index of|\[core\]|"name":/u);
    }
  });
});
