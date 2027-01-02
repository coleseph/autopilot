/**
 * Employer affiliation routes (T-836 part 1c, docs/design/T-835.md 3.2). The database decides: the
 * definers check the owner, both kinds, the verified school and the one live affiliation, and audit
 * with ids only. A refusal the caller may learn from is a 409; anything else is a plain 404.
 */
import { AppError } from '@autopilot/contracts';
import {
  employerAffiliationsConfirm,
  employerAffiliationsCreate,
  employerAffiliationsEnd,
  employerAffiliationsList,
} from '@autopilot/contracts/employer';
import {
  employerAffiliationConfirm,
  employerAffiliationEnd,
  employerAffiliationList,
  employerAffiliationRequest,
} from '@autopilot/db';
import type { FastifyInstance } from 'fastify';
import { defineEmployerRoute } from './routing';
import type { EmployerDeps } from './types';

type Register = (app: FastifyInstance, deps: EmployerDeps) => void;
const OK = { ok: true as const };
const notFound = () => new AppError('not_found', 'Not found');

export const AFFILIATION_HANDLERS: Readonly<Record<string, Register>> = {
  [employerAffiliationsList.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerAffiliationsList, {
      handler: async ({ tx }) => ({
        items: (await employerAffiliationList(tx)).map((a) => ({
          id: a.id,
          studentOrgId: a.studentOrgId,
          schoolOrgId: a.schoolOrgId,
          schoolName: a.schoolName,
          state: a.state,
          endsAt: a.endsAt?.toISOString() ?? null,
          createdAt: a.createdAt.toISOString(),
        })),
      }),
    });
  },
  [employerAffiliationsCreate.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerAffiliationsCreate, {
      handler: async ({ tx, body, traceId }) => {
        const school =
          body.schoolOrgId !== undefined
            ? { schoolOrgId: body.schoolOrgId }
            : { schoolName: body.schoolName ?? '' };
        const made = await employerAffiliationRequest(tx, school, traceId);
        if (made.kind === 'created') return { id: made.id };
        if (made.kind === 'not_student') throw notFound();
        if (made.kind === 'school_unverified')
          throw new AppError('conflict', 'That school is not verified on Autopilot');
        throw new AppError('conflict', 'This organisation already has an affiliation');
      },
    });
  },
  [employerAffiliationsConfirm.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerAffiliationsConfirm, {
      handler: async ({ tx, params, traceId }) => {
        const r = await employerAffiliationConfirm(tx, params.affiliationId, traceId);
        if (r !== 'confirmed') throw notFound();
        return OK;
      },
    });
  },
  [employerAffiliationsEnd.id]: (app, deps) => {
    defineEmployerRoute(app, deps, employerAffiliationsEnd, {
      handler: async ({ tx, params, body, traceId }) => {
        if (!(await employerAffiliationEnd(tx, params.affiliationId, body.reason, traceId)))
          throw notFound();
        return OK;
      },
    });
  },
};
