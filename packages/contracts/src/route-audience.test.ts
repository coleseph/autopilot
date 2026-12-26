/**
 * T-965 D2, AC 2 (contract half): a route serves candidate audiences or the employer audience,
 * never both. The types forbid the mix; defineContract also refuses it at run time, and the
 * candidate route table holds no employer route.
 */
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { assertSingleAudience, defineContract, policySide, type AuthPolicy } from './route';
import { routes } from './routes/index';

const base = { id: 'test.route', method: 'GET', path: '/v1/test', response: z.object({}) } as const;
const cast = (p: unknown) => p as AuthPolicy;

describe('T-965 single-audience routes', () => {
  it('T-965 AC 2: defineContract refuses a policy that mixes candidate and employer audiences', () => {
    const mixed = [
      cast({ kind: 'authenticated', audiences: ['web', 'employer'] }),
      cast({ kind: 'owner', audiences: ['employer'], resource: 'r', idParam: 'id' }),
      cast({ kind: 'org_member', audiences: ['employer', 'web'], roles: ['owner'] }),
      cast({ kind: 'org_member', audiences: ['mobile'], roles: ['owner'] }),
      cast({ kind: 'employer_authenticated', audiences: ['employer', 'extension'] }),
      cast({ kind: 'employer_authenticated', audiences: [] }),
      cast({ kind: 'authenticated', audiences: [] }),
      cast({ kind: 'public', audiences: ['employer'] }),
      cast({ kind: 'system', reason: 'x', audiences: ['web'] }),
    ];
    for (const auth of mixed)
      expect(() => defineContract({ ...base, auth }), JSON.stringify(auth)).toThrow();
  });

  it('T-965 D7: an org_member route names at least one known organisation role', () => {
    for (const roles of [[], ['admin'], undefined])
      expect(() => {
        assertSingleAudience('x', cast({ kind: 'org_member', audiences: ['employer'], roles }));
      }).toThrow(/organisation role/);
    expect(() =>
      defineContract({
        ...base,
        auth: { kind: 'org_member', audiences: ['employer'], roles: ['owner', 'recruiter'] },
      }),
    ).not.toThrow();
    expect(() =>
      defineContract({
        ...base,
        auth: { kind: 'employer_authenticated', audiences: ['employer'] },
      }),
    ).not.toThrow();
  });

  it('T-965 AC 2: every candidate route is on the candidate side or audience-free', () => {
    const employer = Object.values(routes).filter((c) => policySide(c.auth) === 'employer');
    expect(employer.map((c) => c.id)).toEqual([]);
    for (const c of Object.values(routes))
      expect(() => {
        assertSingleAudience(c.id, c.auth);
      }).not.toThrow();
  });
});
