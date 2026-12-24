/**
 * The support console web app (docs/design/T-512.md sections 2 and 5). Sign-in is two steps: the
 * company identity provider (SSO), then a hardware security key checked here. Until both pass the
 * session has no data access. Every request looks the staff member up again, so disabling someone
 * takes effect at once. The app holds only the `autopilot_support` login.
 */
import { readFileSync } from 'node:fs';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { createEnv, type AdminDeps } from './routes/env.js';
import { registerBilling } from './routes/billing.js';
import { registerBreakglass } from './routes/breakglass.js';
import { registerGrants } from './routes/grants.js';
import { registerHome } from './routes/home.js';
import { registerOutbox } from './routes/outbox.js';
import { registerSessions } from './routes/sessions.js';
import { registerSignin } from './routes/signin.js';
import { registerStaff } from './routes/staff.js';

export type { AdminDeps } from './routes/env.js';
export { enrolmentCodeHash, hashEnrolmentCode, newEnrolmentCode } from './enrolment.js';

const PUBLIC = (name: string) => {
  try {
    return readFileSync(new URL(`../public/${name}`, import.meta.url));
  } catch {
    return Buffer.from('');
  }
};

/** Security headers on every response: nothing is cached, framed, sniffed or loaded from elsewhere. */
function addSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onSend', (_req, reply, payload, done) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
    reply.header(
      'content-security-policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    done(null, payload);
  });
}

export async function buildAdminApp(deps: AdminDeps): Promise<FastifyInstance> {
  const env = createEnv(deps);
  const app = Fastify({
    trustProxy: (_addr: string, hop: number) => hop < (deps.trustProxyHops ?? 0),
    bodyLimit: 64 * 1024,
    logger: false,
  });
  await app.register(formbody);
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  addSecurityHeaders(app);

  const staticFiles: Record<string, [Buffer, string]> = {
    '/static/admin.js': [PUBLIC('admin.js'), 'text/javascript; charset=utf-8'],
    '/static/admin.css': [PUBLIC('admin.css'), 'text/css; charset=utf-8'],
  };
  for (const [path, [body, type]] of Object.entries(staticFiles)) {
    app.get(path, (_req, reply) => reply.type(type).send(body));
  }
  app.get('/healthz', () => ({ ok: true }));

  registerSignin(app, env);
  registerHome(app, env);
  registerGrants(app, env);
  registerSessions(app, env);
  registerBilling(app, env);
  registerOutbox(app, env);
  registerBreakglass(app, env);
  registerStaff(app, env);
  return app;
}
