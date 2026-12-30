import { authJwks } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { publicJwk } from '../auth/kms-signer';
import { defineRoute } from '../routing/defineRoute';

/** Exactly the keys this process accepts, so what is published and what verifies cannot differ. */
export function registerJwksRoute(app: FastifyInstance): void {
  defineRoute(app, authJwks, {
    handler: () =>
      Promise.resolve({
        keys: [...app.autopilot.auth.verifierKeys.publicKeys].map(([kid, key]) => ({
          ...publicJwk(key),
          kid,
          alg: 'ES256' as const,
          use: 'sig' as const,
        })),
      }),
  });
}
