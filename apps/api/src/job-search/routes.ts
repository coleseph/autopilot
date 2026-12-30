import { AppError, jobsSearch, jobsSearchCounts, rolesGet } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/** Search and role reads (T-961 part 3). Signed-in candidates only; global data, so no ownership. */
export function registerJobSearchRoutes(app: FastifyInstance): void {
  const caller = (c: {
    tx: object | null;
    principal: { userId: string } | null;
  }): { userId: string; tx: object } => {
    if (c.tx === null || c.principal === null) {
      throw new AppError('internal', 'transaction missing in an authenticated route');
    }
    return { userId: c.principal.userId, tx: c.tx };
  };
  defineRoute(app, jobsSearch, {
    handler: (c) => app.autopilot.jobSearch.search(c.query, caller(c)),
  });
  defineRoute(app, jobsSearchCounts, {
    handler: (c) => app.autopilot.jobSearch.counts(c.query, caller(c)),
  });
  defineRoute(app, rolesGet, {
    handler: async (c) => {
      const found = await app.autopilot.jobSearch.role(c.params.roleId, caller(c));
      if (found === null) throw new AppError('not_found', 'No such role');
      return found;
    },
  });
}
