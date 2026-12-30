import { z } from 'zod';
import { defineContract } from '../route';

/** The public keys that device tokens verify against, by key id (T-890; a JWK Set, RFC 7517). */
export const authJwks = defineContract({
  id: 'auth.jwks',
  method: 'GET',
  path: '/.well-known/jwks.json',
  response: z.object({
    keys: z.array(
      z.object({
        kty: z.literal('EC'),
        crv: z.literal('P-256'),
        x: z.string(),
        y: z.string(),
        kid: z.string(),
        alg: z.literal('ES256'),
        use: z.literal('sig'),
      }),
    ),
  }),
  auth: { kind: 'public' },
});
