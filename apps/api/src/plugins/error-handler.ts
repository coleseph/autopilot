import {
  AppError,
  STATUS_BY_CODE,
  type ErrorBody,
  type ErrorCode,
  type FieldIssue,
} from '@autopilot/contracts';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

export function zodIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), code: i.code }));
}

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export function send(
  reply: FastifyReply,
  traceId: string,
  code: ErrorCode,
  message: string,
  details?: FieldIssue[],
) {
  const body: ErrorBody = { error: { code, message, traceId, ...(details ? { details } : {}) } };
  return reply.status(STATUS_BY_CODE[code]).send(body);
}

export function classify(err: FastifyError): { code: ErrorCode; message: string } | null {
  switch (err.code) {
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return { code: 'payload_too_large', message: 'Request body too large' };
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
      return { code: 'unsupported_media_type', message: 'Only application/json is accepted' };
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
    case 'FST_ERR_CTP_INVALID_CONTENT_LENGTH':
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
    case 'FST_ERR_DUPLICATED_ROUTE':
      return { code: 'invalid_request', message: 'Malformed request' };
    default:
      return err.statusCode === 429 ? { code: 'rate_limited', message: 'Too many requests' } : null;
  }
}

/** Authorization denials: counted by the `authz-denial-spike` alarm (log-only, see the T-105 catalog note). */
const AUTHZ_CODES = new Set<string>(['unauthenticated', 'forbidden', 'step_up_required']);
/** Attempts to get past input validation, size, media-type or rate controls (ASVS V16.3.3). */
const BYPASS_CODES = new Set<string>([
  'rate_limited',
  'invalid_request',
  'payload_too_large',
  'unsupported_media_type',
]);

/**
 * Warn-level security event (ASVS V16.3.2 and V16.3.3). Route pattern only, never the raw URL
 * (it carries ids and query values), and no request content. Log-only: the alarm reads these lines,
 * so a scan cannot flood `audit_events`.
 */
export function logSecurityEvent(
  app: FastifyInstance,
  req: FastifyRequest,
  code: string,
  extra: Record<string, string> = {},
): void {
  const authz = AUTHZ_CODES.has(code) || code === 'ownership_denied';
  app.autopilot.logger.warn(
    {
      event: authz ? 'authz.denied' : 'control.bypass_attempt',
      code,
      traceId: req.id,
      method: req.method,
      route: req.routeOptions.url ?? 'unmatched',
      ...extra,
      ...(req.principal ? { userId: req.principal.userId, audience: req.principal.audience } : {}),
    },
    'request denied',
  );
}

export const isSecurityCode = (code: string) => AUTHZ_CODES.has(code) || BYPASS_CODES.has(code);

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AppError) {
      if (isSecurityCode(err.code)) logSecurityEvent(app, req, err.code);
      return send(reply, req.id, err.code, err.message, err.details);
    }
    const known = classify(err);
    if (known) {
      if (isSecurityCode(known.code)) logSecurityEvent(app, req, known.code);
      // Fastify's own parse errors carry statusCode 400 with client-safe messages we replace anyway.
      return send(reply, req.id, known.code, known.message);
    }
    // Unknown error: generic body; the stack goes to the logger keyed by the trace id only.
    app.autopilot.logger.error({ traceId: req.id, err }, 'unhandled error');
    return send(reply, req.id, 'internal', 'Internal error');
  });
  app.setNotFoundHandler((req, reply) =>
    KNOWN_METHODS.has(req.method)
      ? send(reply, req.id, 'not_found', 'Not found')
      : send(reply, req.id, 'method_not_allowed', 'Method not allowed'),
  );
}
