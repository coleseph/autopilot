import type { AuthPolicy, RouteContract } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { R1, USER_A, USER_B } from './helpers';

export type Caller = 'owner' | 'other' | 'anonymous' | 'extension' | 'mobile' | 'mobile_other';
export type Expected = 'ok' | 401 | 403 | 404;

export interface RouteFixture {
  params?: Record<string, string>; // for owner routes: params that point at resource r1 (owned by USER_A)
  query?: Record<string, string>;
  body?: unknown;
  /** Status the handler returns once authorization passes, when the fixture input is rejected by business rules. */
  passStatus?: number;
  /**
   * Like passStatus but for one caller only. A revoke route's resource is gone once the owner (the
   * first caller) revoked it, so a later caller's 404 means "already revoked"; the owner must still
   * get a 2xx. Their own tests cover that later caller's revoke path.
   */
  passStatusFor?: Partial<Record<Caller, number>>;
}

/** Expected outcome computed from the policy, never written by hand (T-108 section 7). */
export function expected(policy: AuthPolicy, caller: Caller): Expected {
  // A guest route (T-863 D9) answers everybody as a visitor, whoever is signed in.
  if (policy.kind === 'public' || policy.kind === 'guest') return 'ok';
  if (policy.kind === 'system') return caller === 'anonymous' ? 401 : 403;
  if (caller === 'anonymous') return 401;
  // T-965: an employer policy never registers in the candidate API (defineRoute refuses its kind).
  if (policy.kind !== 'authenticated' && policy.kind !== 'owner') return 403;
  const audience =
    caller === 'extension' ? 'extension' : caller.startsWith('mobile') ? 'mobile' : 'web';
  if (!policy.audiences.includes(audience)) return 403;
  // T-906: owner checks hold for a phone exactly as for web.
  if (policy.kind === 'owner' && (caller === 'other' || caller === 'mobile_other')) return 404;
  return 'ok';
}

const headersFor = (caller: Caller): Record<string, string> => {
  switch (caller) {
    case 'owner':
      return { 'x-test-user': USER_A, 'x-csrf-token': 'csrf-1' };
    case 'other':
      return { 'x-test-user': USER_B, 'x-csrf-token': 'csrf-1' };
    case 'extension':
      return { 'x-test-user': USER_A, 'x-test-audience': 'extension' };
    case 'mobile':
      return { 'x-test-user': USER_A, 'x-test-audience': 'mobile' };
    case 'mobile_other':
      return { 'x-test-user': USER_B, 'x-test-audience': 'mobile' };
    case 'anonymous':
      return {};
  }
};

export const CALLERS: Caller[] = [
  'owner',
  'other',
  'anonymous',
  'extension',
  'mobile',
  'mobile_other',
];

export function missingFixtures(
  table: RouteContract[],
  fixtures: Record<string, RouteFixture>,
): string[] {
  return table.filter((c) => c.auth.kind !== 'public' && !fixtures[c.id]).map((c) => c.id);
}

export async function runMatrix(
  app: FastifyInstance,
  table: RouteContract[],
  fixtures: Record<string, RouteFixture>,
): Promise<string[]> {
  const failures: string[] = [];
  for (const c of table) {
    const fx = fixtures[c.id] ?? {};
    const url = c.path.replace(/:([A-Za-z0-9_]+)/g, (_m, k: string) => fx.params?.[k] ?? R1);
    for (const caller of CALLERS) {
      const res = await app.inject({
        method: c.method,
        url,
        query: fx.query ?? {},
        headers: headersFor(caller),
        ...(fx.body === undefined ? {} : { payload: fx.body as object }),
      });
      const want = expected(c.auth, caller);
      const ok =
        want === 'ok'
          ? (res.statusCode >= 200 && res.statusCode < 300) ||
            res.statusCode === fx.passStatus ||
            res.statusCode === fx.passStatusFor?.[caller]
          : res.statusCode === want;
      if (!ok) failures.push(`${c.id} as ${caller}: expected ${want}, got ${res.statusCode}`);
    }
  }
  return failures;
}
