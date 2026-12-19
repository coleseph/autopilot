import type { RouteContract } from '@autopilot/contracts';
import type { AppDeps, Principal } from './deps';

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
  }
  interface FastifyContextConfig {
    autopilotContract?: RouteContract;
  }
  interface FastifyInstance {
    autopilot: AppDeps & { draining: boolean };
  }
}
