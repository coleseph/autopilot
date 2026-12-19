import { openApiDocument, openapiDoc } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';

/** The OpenAPI document is served only outside prod (T-108 S3); in prod the path is a plain 404. */
export function registerMetaRoutes(app: FastifyInstance): void {
  if (app.autopilot.config.ENV === 'prod') return;
  defineRoute(app, openapiDoc, { handler: () => Promise.resolve(openApiDocument) });
}
