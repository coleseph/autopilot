import { describe, expect, it } from 'vitest';
import { as, testApp, USER_A } from './helpers';

const ID = '0190a0b0-0000-7000-8000-0000000000c1';

/** Title search for the profile screens (T-721): the signed-in web user, nothing more than the picker needs. */
describe('GET /v1/catalog/titles', () => {
  const app = (seen: unknown[]) =>
    testApp({
      catalog: {
        searchTitles: (userId, q, limit) => {
          seen.push({ userId, q, limit });
          return Promise.resolve({
            hits: [
              {
                id: ID,
                title: 'Staff Engineer',
                familyId: 'f1',
                familyName: 'Software',
                onetCode: '15-1252.00',
                source: 'onet',
                attribution: 'onet-31.1-cc-by-4.0',
                seniority: 'staff',
                score: 0.9,
              },
            ],
            attributions: [
              { tag: 't', text: 'O*NET', licence: 'CC BY 4.0', url: 'https://x.test' },
            ],
          });
        },
      },
    });

  it('returns the picker fields and the notices, and nothing about scoring or codes', async () => {
    const seen: unknown[] = [];
    const res = await (
      await app(seen)
    ).inject({ method: 'GET', url: '/v1/catalog/titles?q=staff%20eng', headers: as(USER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      hits: [{ id: ID, title: 'Staff Engineer', familyName: 'Software', seniority: 'staff' }],
      attributions: [{ tag: 't', text: 'O*NET', licence: 'CC BY 4.0', url: 'https://x.test' }],
    });
    expect(seen).toEqual([{ userId: USER_A, q: 'staff eng', limit: 10 }]);
  });

  it('refuses no session, a blank or over-long query and unknown parameters', async () => {
    const seen: unknown[] = [];
    const a = await app(seen);
    expect((await a.inject({ method: 'GET', url: '/v1/catalog/titles?q=x' })).statusCode).toBe(401);
    for (const url of [
      '/v1/catalog/titles',
      '/v1/catalog/titles?q=',
      `/v1/catalog/titles?q=${'x'.repeat(101)}`,
      '/v1/catalog/titles?q=x&limit=500',
    ]) {
      const r = await a.inject({ method: 'GET', url, headers: as(USER_A) });
      expect(r.statusCode, url).toBe(400);
    }
    expect(seen).toEqual([]);
  });
});
