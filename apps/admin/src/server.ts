/**
 * Admin process start (T-701 part 1c). Builds the console from a validated config: support database
 * connection, WorkOS staff SSO and sessions, WebAuthn with the FIDO metadata, and the break-glass
 * broker when configured. Adds /readyz (database ping, 503 while draining) and a bounded graceful stop.
 */
import { connectSupport, deriveInviteKey, poolAuthFromEnv } from '@autopilot/db/support';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildAdminApp } from './app.js';
import { createLambdaBroker } from './breakglass-lambda.js';
import { createLambdaInvoke } from './lambda-invoke.js';
import { parseAaguids, parseList, type AdminBootConfig } from './config.js';
import { createWorkOsSessions } from './provider-sessions.js';
import { createWorkOsSso } from './sso.js';
import { createWebAuthn, initFidoMetadata, type MetadataServiceLike } from './webauthn.js';

/** The longest a shutdown waits for in-flight requests before the process exits anyway. */
export const DRAIN_CEILING_MS = 25_000;

export interface AdminStartOptions {
  /** Test seam: the FIDO metadata service (the real one downloads the signed MDS3 BLOB). */
  readonly fido?: MetadataServiceLike;
  /** Runs after the server closed: releases what the caller opened. */
  readonly onClose?: () => Promise<void>;
}

export interface StartedAdmin {
  readonly app: FastifyInstance;
  /** readyz 503, close once in-flight requests finish (ceiling), close the pool. Idempotent. */
  stop(ceilingMs?: number): Promise<number>;
}

function brokerFor(config: AdminBootConfig) {
  if (config.BREAKGLASS_BROKER_FUNCTION === undefined) return undefined;
  const lambda = new LambdaClient(
    config.AWS_REGION === undefined ? {} : { region: config.AWS_REGION },
  );
  return createLambdaBroker(createLambdaInvoke(lambda, config.BREAKGLASS_BROKER_FUNCTION));
}

export async function start(
  config: AdminBootConfig,
  opts: AdminStartOptions = {},
): Promise<StartedAdmin> {
  const origin = new URL(config.ADMIN_ORIGIN);
  // Fail closed: without the FIDO metadata the app must not start, since registration would trust any chain.
  await initFidoMetadata(parseList(config.FIDO_MDS_SERVERS), opts.fido);
  const conn = connectSupport(
    config.DATABASE_URL,
    5,
    poolAuthFromEnv({
      DB_IAM_AUTH: config.DB_IAM_AUTH,
      DB_SSL_CA_FILE: config.DB_SSL_CA_FILE,
      AWS_REGION: config.AWS_REGION,
    }),
  );
  const breakglass = brokerFor(config);
  const app = await buildAdminApp({
    db: conn.db,
    sso: createWorkOsSso({
      clientId: config.WORKOS_CLIENT_ID,
      apiKey: config.WORKOS_API_KEY,
      organizationId: config.WORKOS_STAFF_ORG_ID,
      redirectUri: `${config.ADMIN_ORIGIN}/auth/callback`,
    }),
    ssoPolicy: {
      staffOrganizationId: config.WORKOS_STAFF_ORG_ID,
      emailDomain: config.STAFF_EMAIL_DOMAIN,
    },
    webauthn: createWebAuthn({
      rpId: origin.hostname,
      rpName: 'Autopilot support',
      origin: origin.origin,
      allowedAaguids: parseAaguids(config.HARDWARE_KEY_AAGUIDS),
    }),
    providerSessions: createWorkOsSessions({ apiKey: config.WORKOS_API_KEY }),
    ...(breakglass ? { breakglass } : {}),
    sessionSecret: config.SESSION_SECRET,
    invites: {
      ...(config.INVITE_STAFF_EMAIL === '' ? {} : { staffEmail: config.INVITE_STAFF_EMAIL }),
      ...(config.INVITE_CODE_KEY === undefined
        ? {}
        : { key: deriveInviteKey(config.INVITE_CODE_KEY) }),
    },
    trustProxyHops: config.TRUST_PROXY_HOPS,
  });
  let draining = false;
  app.get('/readyz', async (_req, reply) => {
    if (draining) return reply.code(503).send({ status: 'draining' });
    try {
      await conn.db.execute(sql`select 1`);
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
  let stopping: Promise<number> | undefined;
  const stop = (ceilingMs = DRAIN_CEILING_MS) => {
    stopping ??= (async () => {
      draining = true;
      let timer: NodeJS.Timeout | undefined;
      const ceiling = new Promise<number>((resolve) => {
        timer = setTimeout(() => {
          resolve(1);
        }, ceilingMs);
        timer.unref();
      });
      const closed = app.close().then(
        () => 0,
        () => 1,
      );
      const code = await Promise.race([closed, ceiling]);
      clearTimeout(timer);
      try {
        await conn.close();
        await opts.onClose?.();
        return code;
      } catch {
        return 1;
      }
    })();
    return stopping;
  };
  await app.listen({ host: config.HOST, port: config.PORT });
  return { app, stop };
}
