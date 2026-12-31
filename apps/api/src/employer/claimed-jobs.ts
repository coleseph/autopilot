/**
 * Employer routes for claiming or linking crawled jobs (T-967 part 3, docs/design/T-967.md D5 to D10, D12).
 * Every route needs a verified organisation (the router checks it in the request's transaction); the
 * definers check the role again, the domain and the evidence, and write the audit rows. The consent
 * text is held here by version: the words stored with a permission are never a client's.
 */
import { AppError } from '@autopilot/contracts';
import {
  employerDeliveryChoose,
  employerJobsClaim,
  employerJobsClaimable,
  employerLinksCreate,
  employerLinksList,
  employerPermissionsGrant,
  employerPermissionsList,
  employerPermissionsWithdraw,
} from '@autopilot/contracts/employer';
import {
  ClaimRefusal,
  employerClaimable,
  employerClaimJobs,
  employerLinkCreate,
  employerLinkList,
  employerPermissionGrant,
  employerPermissionList,
  employerPermissionWithdraw,
  employerSetDelivery,
} from '@autopilot/db';
import type { FastifyInstance } from 'fastify';
import { defineEmployerRoute } from './routing';
import type { EmployerDeps } from './types';

type Register = (app: FastifyInstance, deps: EmployerDeps) => void;

const BASE_TEXT =
  'We give Autopilot permission to read the jobs on our careers board and to show the ones we pick, with our company name, on its job pages. We can withdraw this at any time, and the jobs go back to how they were before.';
/** The text the owner saw at the tap, by version; a version is never edited, a new one is added. */
export const PERMISSION_TEXTS = {
  v1: BASE_TEXT,
  'v1-description': `${BASE_TEXT} This includes showing the full job description.`,
} as const;

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

/** A definer's refusal becomes the API's answer; a missing permission is a 404 (D5 of T-965). */
async function answering<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof ClaimRefusal)) throw err;
    if (err.code === 'not_found') throw new AppError('not_found', 'Not found');
    if (err.code === 'permission_exists')
      throw new AppError('conflict', 'This organisation already gave permission for that company');
    if (err.code === 'not_your_domain')
      throw new AppError('forbidden', 'That company is not on a domain your organisation verified');
    throw new AppError('forbidden', 'Not allowed');
  }
}

export const CLAIMED_JOBS_HANDLERS: Readonly<Record<string, Register>> = {
  [employerLinksList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerLinksList, {
      handler: async ({ tx }) => ({
        items: (await employerLinkList(tx)).map((l) => ({
          ...l,
          status: l.status as 'pending' | 'reading' | 'listing' | 'listed' | 'refused' | 'failed',
          createdAt: l.createdAt.toISOString(),
        })),
      }),
    });
  },
  [employerLinksCreate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerLinksCreate, {
      handler: async ({ tx, body, traceId }) => {
        const made = await answering(() => employerLinkCreate(tx, body.url, traceId));
        if (made.kind === 'queued') return { id: made.id };
        if (made.kind === 'too_many_open')
          throw new AppError('conflict', 'This organisation has five links waiting already');
        if (made.kind === 'daily_cap')
          throw new AppError('rate_limited', 'You have pasted your links for today');
        throw new AppError('invalid_request', 'That is not a link we can read', [
          { path: 'url', code: 'invalid_url' },
        ]);
      },
    });
  },
  [employerPermissionsList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerPermissionsList, {
      handler: async ({ tx }) => ({
        items: (await employerPermissionList(tx)).map((p) => ({
          ...p,
          grantedAt: p.grantedAt.toISOString(),
          withdrawnAt: iso(p.withdrawnAt),
        })),
      }),
    });
  },
  [employerPermissionsGrant.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerPermissionsGrant, {
      handler: async ({ tx, body, traceId }) => {
        const textVersion = body.showsDescription ? 'v1-description' : 'v1';
        const id = await answering(() =>
          employerPermissionGrant(
            tx,
            {
              companyId: body.companyId,
              textVersion,
              text: PERMISSION_TEXTS[textVersion],
              showsDescription: body.showsDescription,
            },
            traceId,
          ),
        );
        return { id, textVersion };
      },
    });
  },
  [employerPermissionsWithdraw.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerPermissionsWithdraw, {
      handler: async ({ tx, params, traceId }) => ({
        released: await answering(() =>
          employerPermissionWithdraw(tx, params.permissionId, traceId),
        ),
      }),
    });
  },
  [employerJobsClaimable.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsClaimable, {
      handler: async ({ tx, params, traceId }) => ({
        items: await answering(() => employerClaimable(tx, params.permissionId, 100, traceId)),
      }),
    });
  },
  [employerJobsClaim.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerJobsClaim, {
      handler: async ({ tx, params, body, traceId }) => ({
        claimed: await answering(() =>
          employerClaimJobs(tx, params.permissionId, body.jobIds, traceId),
        ),
      }),
    });
  },
  [employerDeliveryChoose.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerDeliveryChoose, {
      handler: async ({ tx, body, traceId }) => ({
        updated: await answering(() => employerSetDelivery(tx, body.choice, traceId)),
      }),
    });
  },
};
