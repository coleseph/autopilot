/**
 * Employer route handlers (T-965 part 2). Each runs inside withEmployerTx, so RLS by organisation
 * and the owner-only policies (0103) hold whatever the handler does; a write the database refuses
 * changes no row and answers 404, the same as a missing id (D5).
 */
import { createHash } from 'node:crypto';
import { AppError, type RouteContract } from '@autopilot/contracts';
import {
  employerInvitationsAccept,
  employerInvitationsCreate,
  employerInvitationsList,
  employerInvitationsRevoke,
  employerMe,
  employerMembersList,
  employerMembersRemove,
  employerMembersUpdate,
  employerOrgsCreate,
  employerOrgsList,
} from '@autopilot/contracts/employer';
import {
  employerAcceptInvitation,
  employerCreateInvitation,
  employerCreateOrg,
  employerMe as loadMe,
  employerMemberList,
  employerOrgsOf,
  employerPendingInvitations,
  employerRemoveMember,
  employerRevokeInvitation,
  employerSetMemberRole,
} from '@autopilot/db';
import { EMPLOYER_AUTH_HANDLERS } from './auth-routes';
import type { FastifyInstance } from 'fastify';
import { defineEmployerRoute } from './routing';
import type { EmployerDeps } from './types';

const OK = { ok: true as const };
const notFound = () => new AppError('not_found', 'Not found');
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest();
const tokenHash = (token: string) => sha256(Buffer.from(token, 'base64url'));

/** The last-owner trigger's refusal (check_violation, D7) becomes 409; anything else is rethrown. */
async function keepingAnOwner<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const code =
      (err as { cause?: { code?: unknown } }).cause?.code ?? (err as { code?: unknown }).code;
    if (code === '23514')
      throw new AppError('conflict', 'An organisation keeps at least one owner');
    throw err;
  }
}

type Register = (app: FastifyInstance, deps: EmployerDeps) => void;

const HANDLERS: Readonly<Record<string, Register>> = {
  [employerMe.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerMe, {
      handler: async ({ tx }) => {
        const me = await loadMe(tx);
        // A disabled account gets 401 here; its other calls find no organisation (the definers
        // check status = 'active'), and sign-in refuses it. The session itself ends at its limits.
        if (me === null) throw new AppError('unauthenticated', 'Authentication required');
        return me;
      },
    });
  },
  [employerOrgsList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerOrgsList, {
      handler: async ({ tx }) => ({ items: await employerOrgsOf(tx) }),
    });
  },
  [employerOrgsCreate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerOrgsCreate, {
      handler: async ({ tx, body, traceId }) => ({
        id: await employerCreateOrg(tx, body.name, traceId),
      }),
    });
  },
  [employerMembersList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerMembersList, {
      handler: async ({ tx }) => ({ items: await employerMemberList(tx) }),
    });
  },
  [employerMembersUpdate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerMembersUpdate, {
      handler: async ({ tx, params, body, traceId }) => {
        const changed = await keepingAnOwner(() =>
          employerSetMemberRole(tx, params.memberId, body.role, traceId),
        );
        if (!changed) throw notFound();
        return OK;
      },
    });
  },
  [employerMembersRemove.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerMembersRemove, {
      handler: async ({ tx, params, traceId }) => {
        const removed = await keepingAnOwner(() =>
          employerRemoveMember(tx, params.memberId, traceId),
        );
        if (!removed) throw notFound();
        return OK;
      },
    });
  },
  [employerInvitationsList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerInvitationsList, {
      handler: async ({ tx }) => ({
        items: (await employerPendingInvitations(tx)).map((i) => ({
          ...i,
          expiresAt: i.expiresAt.toISOString(),
        })),
      }),
    });
  },
  [employerInvitationsCreate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerInvitationsCreate, {
      handler: async ({ tx, params, body, principal, traceId }) => {
        const raw = deps.randomBytes(32);
        const token = Buffer.from(raw).toString('base64url');
        const created = await employerCreateInvitation(
          tx,
          {
            orgId: params.orgId,
            invitedBy: principal.employerUserId,
            email: body.email,
            role: body.role,
            tokenHash: sha256(raw),
          },
          traceId,
        );
        // One pending invitation per email (D8). The owner sees that one exists, never its token.
        if (created.kind === 'daily_cap')
          throw new AppError(
            'rate_limited',
            'This organisation has sent its invitations for today',
          );
        if (created.kind === 'pending_exists')
          throw new AppError('conflict', 'An invitation to this email is already pending');
        return { id: created.id, token, expiresAt: created.expiresAt.toISOString() };
      },
    });
  },
  [employerInvitationsRevoke.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerInvitationsRevoke, {
      handler: async ({ tx, params, traceId }) => {
        if (!(await employerRevokeInvitation(tx, params.invitationId, traceId))) throw notFound();
        return OK;
      },
    });
  },
  [employerInvitationsAccept.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerInvitationsAccept, {
      handler: async ({ tx, body, traceId }) => {
        const orgId = await employerAcceptInvitation(tx, tokenHash(body.token), traceId);
        // Unknown, expired, used, revoked or someone else's: one answer (D8).
        if (orgId === null) throw notFound();
        return { orgId };
      },
    });
  },
};

/** Registers the table's routes; a contract with no handler here is a start-up error. */
export function registerEmployerRoutes(
  app: FastifyInstance,
  deps: EmployerDeps,
  routes: Readonly<Record<string, RouteContract>>,
  extra: Readonly<Record<string, Register>> = {},
): void {
  for (const c of Object.values(routes)) {
    const register = HANDLERS[c.id] ?? EMPLOYER_AUTH_HANDLERS[c.id] ?? extra[c.id];
    if (register === undefined) throw new Error(`employer route ${c.id} has no handler`);
    register(app, deps);
  }
}
