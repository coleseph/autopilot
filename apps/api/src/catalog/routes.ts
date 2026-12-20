import { AppError, catalogTitlesSearch } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/** Title search (T-201). Signed-in users only; the default rate class applies through the T-709 store. */
export function registerCatalogRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.catalog;
  defineRoute(app, catalogTitlesSearch, {
    handler: (c) => {
      if (c.tx === null)
        throw new AppError('internal', 'transaction missing in an authenticated route');
      return svc.searchTitles(c.tx, c.query.q, c.query.limit);
    },
  });
}
