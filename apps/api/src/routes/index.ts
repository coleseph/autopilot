import type { FastifyInstance } from 'fastify';
import { registerHealthRoutes } from './health';
import { registerProfileRoutes } from '../profiles/routes';
import { registerMetaRoutes } from './meta';

/** Registers every route module. Routes outside defineRoute are rejected by the onRoute hook. */
export function registerRoutes(app: FastifyInstance): void {
  registerHealthRoutes(app);
  registerMetaRoutes(app);
  registerProfileRoutes(app);
}
