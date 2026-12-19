import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';

/** Response headers for every reply, errors included (T-108 S3, TM-API-06). */
export function registerSecurityHeaders(app: FastifyInstance, config: Config): void {
  app.addHook('onSend', (req, reply, payload, done) => {
    void reply
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'strict-origin-when-cross-origin')
      .header('content-security-policy', "default-src 'none'; frame-ancestors 'none'")
      .header('cross-origin-resource-policy', 'same-site')
      .header('x-request-id', req.id)
      .removeHeader('x-powered-by');
    if (config.ENV === 'prod' || config.ENV === 'staging') {
      void reply.header('strict-transport-security', 'max-age=63072000; includeSubDomains');
    }
    done(null, payload);
  });
}
