/**
 * T-816: the authentication rules of every route (enforceAuthn, requireStepUp) as one golden table.
 * Each line is a case and its exact outcome (`ok`, or the error code and message), so any change to a
 * rule, an order of checks or a message shows up as a diff in __golden__/authz-rules.txt. Regenerate
 * with `npx vitest run --project unit apps/api/test/authz-rules.oracle.test.ts -u` and review the diff.
 */
import {
  AppError,
  STEP_UP_MAX_AGE_S,
  type AuthPolicy,
  type RouteContract,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { Principal } from '../src/deps';
import { enforceAuthn, requireStepUp } from '../src/routing/authz';

const NOW = 1_800_000_000;

function outcome(fn: () => void): string {
  try {
    fn();
    return 'ok';
  } catch (err) {
    if (err instanceof AppError) return `${err.code}: ${err.message}`;
    return `THREW ${String(err)}`;
  }
}

const contract = (auth: AuthPolicy, over: Partial<RouteContract> = {}): RouteContract =>
  ({ id: 'x.read', method: 'GET', path: '/v1/x', auth, ...over }) as RouteContract;

const POLICIES: Record<string, AuthPolicy> = {
  public: { kind: 'public' },
  system: { kind: 'system', reason: 'worker only' },
  'auth[web]': { kind: 'authenticated', audiences: ['web'] },
  'auth[extension]': { kind: 'authenticated', audiences: ['extension'] },
  'owner[web,mobile]': {
    kind: 'owner',
    audiences: ['web', 'mobile'],
    resource: 'application',
    idParam: 'id',
  },
};

const fresh = { authTime: NOW - 10, stepUp: { method: 'totp' as const, at: NOW - 10 } };
const PRINCIPALS: Record<string, Principal | null> = {
  none: null,
  'web+csrf': { userId: 'u1', audience: 'web', csrfToken: 'tok' },
  'web-no-csrf': { userId: 'u1', audience: 'web' },
  extension: { userId: 'u1', audience: 'extension' },
  mobile: { userId: 'u1', audience: 'mobile' },
};

describe('authentication rules golden table (T-816)', () => {
  it('matches __golden__/authz-rules.txt', async () => {
    const out: string[] = [];

    out.push('# policy x principal x method (csrf header "tok")');
    for (const [pn, policy] of Object.entries(POLICIES))
      for (const [qn, principal] of Object.entries(PRINCIPALS))
        for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'DELETE'])
          out.push(
            `${pn} ${qn} ${method}: ${outcome(() => {
              enforceAuthn(contract(policy), principal, method, 'tok', NOW);
            })}`,
          );

    out.push('', '# web CSRF on POST');
    const web = PRINCIPALS['web+csrf'] as Principal;
    for (const [label, header] of [
      ['matching', 'tok'],
      ['different', 'tok2'],
      ['prefix', 'to'],
      ['empty', ''],
      ['missing', undefined],
    ] as const)
      out.push(
        `header ${label}: ${outcome(() => {
          enforceAuthn(contract(POLICIES['auth[web]'] as AuthPolicy), web, 'POST', header, NOW);
        })}`,
      );
    out.push(
      `session without token, header "": ${outcome(() => {
        enforceAuthn(
          contract(POLICIES['auth[web]'] as AuthPolicy),
          { ...web, csrfToken: '' },
          'POST',
          '',
          NOW,
        );
      })}`,
    );
    for (const m of ['get', 'Post'])
      out.push(
        `method ${m} without header: ${outcome(() => {
          enforceAuthn(contract(POLICIES['auth[web]'] as AuthPolicy), web, m, undefined, NOW);
        })}`,
      );

    out.push('', '# pending identity link');
    const linking: Principal = { ...web, linkPending: true };
    for (const path of ['/v1/auth/link/confirm', '/v1/auth/', '/v1/authx', '/v1/x', '/x/v1/auth/y'])
      out.push(
        `${path}: ${outcome(() => {
          enforceAuthn(
            contract(POLICIES['auth[web]'] as AuthPolicy, { path }),
            linking,
            'GET',
            undefined,
            NOW,
          );
        })}`,
      );

    out.push('', '# deletion grace period');
    const deleting: Principal = { ...web, pendingDeletion: true };
    for (const id of ['auth.me', 'privacy.cancelDeletion', 'privacy.export', 'applications.list'])
      out.push(
        `${id}: ${outcome(() => {
          enforceAuthn(
            contract(POLICIES['auth[web]'] as AuthPolicy, { id }),
            deleting,
            'GET',
            undefined,
            NOW,
          );
        })}`,
      );
    out.push(
      `link pending and deleting, /v1/x: ${outcome(() => {
        enforceAuthn(
          contract(POLICIES['auth[web]'] as AuthPolicy),
          { ...deleting, linkPending: true },
          'GET',
          undefined,
          NOW,
        );
      })}`,
    );

    out.push('', `# step-up (max age ${STEP_UP_MAX_AGE_S} s)`);
    const ages: [string, number | undefined][] = [
      ['fresh', NOW - 10],
      ['at limit', NOW - STEP_UP_MAX_AGE_S],
      ['one over', NOW - STEP_UP_MAX_AGE_S - 1],
      ['missing', undefined],
    ];
    for (const [a, authTime] of ages)
      for (const [g, at] of ages) {
        const p: Principal = {
          userId: 'u1',
          audience: 'mobile',
          ...(authTime === undefined ? {} : { authTime }),
          ...(at === undefined ? {} : { stepUp: { method: 'passkey', at } }),
        };
        out.push(
          `sign-in ${a}, grant ${g}: ${outcome(() => {
            requireStepUp(p, NOW);
          })}`,
        );
      }
    out.push(
      `route with stepUp, fresh: ${outcome(() => {
        enforceAuthn(
          contract(POLICIES['owner[web,mobile]'] as AuthPolicy, { stepUp: true }),
          { userId: 'u1', audience: 'mobile', ...fresh },
          'POST',
          undefined,
          NOW,
        );
      })}`,
    );
    out.push(
      `route with stepUp, no grant: ${outcome(() => {
        enforceAuthn(
          contract(POLICIES['owner[web,mobile]'] as AuthPolicy, { stepUp: true }),
          { userId: 'u1', audience: 'mobile', authTime: NOW },
          'POST',
          undefined,
          NOW,
        );
      })}`,
    );
    out.push(
      `route without stepUp, no grant: ${outcome(() => {
        enforceAuthn(
          contract(POLICIES['owner[web,mobile]'] as AuthPolicy),
          { userId: 'u1', audience: 'mobile' },
          'POST',
          undefined,
          NOW,
        );
      })}`,
    );

    await expect(out.join('\n') + '\n').toMatchFileSnapshot('__golden__/authz-rules.txt');
  });
});
