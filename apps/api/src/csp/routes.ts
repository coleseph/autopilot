import { cspReport } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';
import { cspViolations, violationsFrom } from './report';

/**
 * T-804: counts the violations a browser reports and logs the three closed fields. It answers the
 * same for any body that is not too large, so it tells a prober nothing, and it never reads the
 * session, the cookies, the user agent or the address.
 */
export function registerCspRoutes(app: FastifyInstance): void {
  defineRoute(app, cspReport, {
    handler: (ctx) => {
      for (const v of violationsFrom(ctx.rawBody)) {
        cspViolations.add(1, { csp_directive: v.directive.replaceAll('-', '_') });
        app.autopilot.logger.info(
          { event: 'csp_violation', directive: v.directive, blocked: v.blocked, path: v.path },
          'csp violation reported',
        );
      }
      return Promise.resolve({ ok: true as const });
    },
  });
}
