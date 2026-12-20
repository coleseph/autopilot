import { AppError, catalogTitlesSearch } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/** Title catalog search for the profile screens (T-721). Opens its own transaction. */
export function registerCatalogRoutes(app: FastifyInstance): void {
  defineRoute(app, catalogTitlesSearch, {
    handler: async (c) => {
      const userId = c.principal?.userId;
      if (userId === undefined) throw new AppError('internal', 'principal missing');
      const r = await app.autopilot.catalog.searchTitles(userId, c.query.q, 10);
      return {
        hits: r.hits.map((h) => ({
          id: h.id,
          title: h.title,
          familyName: h.familyName,
          seniority: h.seniority,
        })),
        attributions: r.attributions.map((a) => ({ ...a })),
      };
    },
  });
}
