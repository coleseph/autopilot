/**
 * Per-route request metrics (T-718 section 3.1, AC 1). One onResponse hook counts every response,
 * errors and 404s included, by the contract's route id (never the URL), method and status class,
 * and records its duration. A request that matched no contract route counts as `unmatched`.
 */
import {
  DURATION_BUCKETS_MS,
  UNMATCHED_ROUTE,
  defineCounter,
  defineHistogram,
  statusClass,
} from '@autopilot/observability';
import type { FastifyInstance } from 'fastify';

const ATTRS = ['route', 'method', 'status_class'] as const;

export const httpRequests = defineCounter({
  name: 'http.server.requests',
  description: 'API responses by route id, method and status class',
  unit: '1',
  attributes: ATTRS,
});

export const httpDuration = defineHistogram({
  name: 'http.server.duration',
  description: 'API response time by route id, method and status class',
  unit: 'ms',
  attributes: ATTRS,
  boundaries: DURATION_BUCKETS_MS,
});

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export function registerRequestMetrics(app: FastifyInstance): void {
  app.addHook('onResponse', (req, reply, done) => {
    const contract = req.routeOptions.config.autopilotContract;
    const method = contract?.method ?? req.method;
    // HEAD and CORS preflights are not API calls; their method is not a dimension.
    if (METHODS.has(method)) {
      const attrs = {
        route: contract?.id ?? UNMATCHED_ROUTE,
        method,
        status_class: statusClass(reply.statusCode),
      };
      httpRequests.add(1, attrs);
      httpDuration.record(reply.elapsedTime, attrs);
    }
    done();
  });
}
