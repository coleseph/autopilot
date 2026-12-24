/**
 * T-810: walks the real route table as a user in the deletion grace period. Every authenticated
 * route answers 403 `pending_deletion` with no detail, except the closed PENDING_DELETION_ROUTE_IDS.
 */
import { PENDING_DELETION_ROUTE_IDS, routeTable, type RouteContract } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { Principal } from '../src/deps';
import { createTestAuth } from './auth-helpers';
import { fixtures } from './fixtures';
import { R1, testApp, USER_A } from './helpers';

const signedInRoutes = (t: RouteContract[]) =>
  t.filter((c) => c.auth.kind === 'authenticated' || c.auth.kind === 'owner');

describe('the deletion grace period allowlist (T-810)', () => {
  it('names only real web routes', () => {
    const byId = new Map<string, RouteContract>(routeTable.map((c) => [c.id, c]));
    for (const id of PENDING_DELETION_ROUTE_IDS) {
      const c = byId.get(id);
      expect(c, id).toBeDefined();
      expect(c && signedInRoutes([c]).length, `${id} is a signed-in route`).toBe(1);
    }
  });

  it('every other signed-in route refuses with 403 pending_deletion, from web and extension', async () => {
    const auth = createTestAuth();
    const now = () => Math.floor(Date.now() / 1000);
    const app = await testApp(
      {
        auth: auth.services,
        principals: {
          resolve: (h): Promise<Principal | null> =>
            Promise.resolve({
              userId: USER_A,
              audience:
                h['x-test-audience'] === 'extension' || h['x-test-audience'] === 'mobile'
                  ? h['x-test-audience']
                  : 'web',
              csrfToken: 'csrf-1',
              authTime: now(),
              sid: 'sid-1',
              pairingId: R1,
              stepUp: { method: 'passkey' as const, at: now() },
              pendingDeletion: true,
            }),
        },
      },
      {},
    );
    const failures: string[] = [];
    let refused = 0;
    for (const c of signedInRoutes(routeTable)) {
      const audiences =
        c.auth.kind === 'public' || c.auth.kind === 'system' ? [] : c.auth.audiences;
      for (const audience of audiences) {
        const fx = fixtures[c.id] ?? {};
        const url = c.path.replace(/:([A-Za-z0-9_]+)/g, (_m, k: string) => fx.params?.[k] ?? R1);
        const res = await app.inject({
          method: c.method,
          url,
          query: fx.query ?? {},
          headers: { 'x-csrf-token': 'csrf-1', 'x-test-audience': audience },
          ...(fx.body === undefined ? {} : { payload: fx.body as object }),
        });
        const body = res.json<{ error?: { code: string; details?: unknown } }>();
        const isRefusal = res.statusCode === 403 && body.error?.code === 'pending_deletion';
        if (PENDING_DELETION_ROUTE_IDS.has(c.id)) {
          if (isRefusal) failures.push(`${c.id} (${audience}) is allowed but refused`);
        } else if (!isRefusal || body.error?.details !== undefined) {
          failures.push(`${c.id} (${audience}): got ${res.statusCode} ${body.error?.code ?? ''}`);
        } else refused++;
      }
    }
    expect(failures).toEqual([]);
    expect(refused).toBeGreaterThan(100);
  });
});
