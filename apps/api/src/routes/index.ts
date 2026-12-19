import type { FastifyInstance } from 'fastify';
import { registerFileRoutes } from '../files/routes';
import { registerHealthRoutes } from './health';
import { registerMetaRoutes } from './meta';

/** Registers every route module. Routes outside defineRoute are rejected by the onRoute hook. */
export function registerRoutes(app: FastifyInstance): void {
  registerHealthRoutes(app);
  registerMetaRoutes(app);
  registerFileRoutes(app);
}
