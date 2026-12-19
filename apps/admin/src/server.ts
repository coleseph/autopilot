import { connectSupport } from '@autopilot/db/support';
import { buildAdminApp } from './app.js';
import { loadConfig, parseAaguids, parseList } from './config.js';
import { createWorkOsSessions } from './provider-sessions.js';
import { createWorkOsSso } from './sso.js';
import { createWebAuthn, initFidoMetadata } from './webauthn.js';

/** Process entry for the admin app. */
export async function start(): Promise<void> {
  const config = loadConfig();
  const origin = new URL(config.ADMIN_ORIGIN);
  // Fail closed: without the FIDO metadata the app must not start, since registration would trust any chain.
  await initFidoMetadata(parseList(config.FIDO_MDS_SERVERS));
  const conn = connectSupport(config.DATABASE_URL);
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
    sessionSecret: config.SESSION_SECRET,
    trustProxyHops: config.TRUST_PROXY_HOPS,
  });
  process.once(
    'SIGTERM',
    () =>
      void app
        .close()
        .then(() => conn.close())
        .then(() => process.exit(0))
        .catch(() => process.exit(1)),
  );
  await app.listen({ host: config.HOST, port: config.PORT });
}
