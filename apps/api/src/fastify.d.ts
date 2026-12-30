import type { RouteContract } from '@autopilot/contracts';
import type { RequestTrace } from '@autopilot/observability';
import type { SetCookie } from './auth/cookies';
import type { AppDeps, Principal } from './deps';
import type { EmployerPrincipal } from './employer/types';

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
    /** Set-Cookie changes collected during the request; applied in onSend. */
    pendingCookies: SetCookie[];
    /** The request's span and trace origin (T-805); started first in onRequest, ended in onResponse. */
    requestTrace: RequestTrace | null;
    /** The employer process's caller (T-965); always null in the candidate process. */
    employerPrincipal: EmployerPrincipal | null;
  }
  interface FastifyContextConfig {
    autopilotContract?: RouteContract;
  }
  interface FastifyInstance {
    autopilot: AppDeps & { draining: boolean };
  }
}
