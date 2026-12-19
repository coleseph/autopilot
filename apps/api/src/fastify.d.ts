import type { RouteContract } from '@autopilot/contracts';
import type { SetCookie } from './auth/cookies';
import type { AppDeps, Principal } from './deps';

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
    /** Set-Cookie changes collected during the request; applied in onSend. */
    pendingCookies: SetCookie[];
  }
  interface FastifyContextConfig {
    autopilotContract?: RouteContract;
  }
  interface FastifyInstance {
    autopilot: AppDeps & { draining: boolean };
  }
}
