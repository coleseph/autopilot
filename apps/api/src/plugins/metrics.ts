/**
 * Per-route request metrics (T-718 section 3.1, AC 1). One onResponse hook counts every response,
 * errors and 404s included, by the contract's route id (never the URL), method and status class,
 * and records its duration. A request that matched no contract route counts as `unmatched`.
 *
 * The SLO instruments (§4) count the same responses once more, leaving out `unmatched` and the
 * health routes: `api.slo.requests` by status class (rolled up to a total for the availability
 * ratio) and `api.slo.duration` by latency class (`standard`, or `llm` for model routes; upload
 * routes have no latency SLO).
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

export const sloRequests = defineCounter({
  name: 'api.slo.requests',
  description: 'API responses counted by the availability SLO, by status class',
  unit: '1',
  attributes: ['status_class'],
  rollups: [[]],
});

export const sloDuration = defineHistogram({
  name: 'api.slo.duration',
  description: 'API response time counted by the latency SLOs, by latency class',
  unit: 'ms',
  attributes: ['latency_class'],
  boundaries: DURATION_BUCKETS_MS,
});

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const HEALTH_ROUTES = new Set(['health.live', 'health.ready']);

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
      if (contract !== undefined && !HEALTH_ROUTES.has(contract.id)) {
        sloRequests.add(1, { status_class: attrs.status_class });
        if (contract.rateLimit !== 'upload')
          sloDuration.record(reply.elapsedTime, {
            latency_class: contract.rateLimit === 'llm' ? 'llm' : 'standard',
          });
      }
    }
    done();
  });
}
