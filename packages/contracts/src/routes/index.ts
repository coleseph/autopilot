import { healthLive, healthReady } from './health';
import { openapiDoc } from './openapi';

/** Every endpoint, keyed by contract id. Add new route contracts here; the client and OpenAPI follow. */
export const routes = {
  'health.live': healthLive,
  'health.ready': healthReady,
  'meta.openapi': openapiDoc,
} as const;

export type RouteId = keyof typeof routes;
