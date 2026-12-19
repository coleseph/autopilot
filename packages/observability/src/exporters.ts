/** Exporters and Sentry scrubbing (T-112). No endpoint or DSN is hard-coded: both come from config. */
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import type { SpanExporter } from '@opentelemetry/sdk-trace-base';
import { redactingExporter } from './init.js';
import { sanitizeValue, scrubString } from './redact.js';

export interface OtlpOptions {
  /** e.g. https://otlp.example.com/v1/traces */
  url: string;
  headers?: Record<string, string>;
}

/** OTLP/HTTP exporter whose spans pass the attribute allow-list before leaving the process. */
export function createTraceExporter(options: OtlpOptions): SpanExporter {
  const inner = new OTLPTraceExporter({
    url: options.url,
    ...(options.headers ? { headers: options.headers } : {}),
  });
  return redactingExporter(inner);
}

interface SentryLikeEvent {
  message?: string;
  user?: unknown;
  request?: {
    url?: string;
    query_string?: unknown;
    cookies?: unknown;
    headers?: unknown;
    data?: unknown;
  };
  exception?: { values?: { value?: string; stacktrace?: unknown; type?: string }[] };
  breadcrumbs?: { message?: string; data?: unknown }[];
  extra?: unknown;
  contexts?: unknown;
  tags?: Record<string, unknown>;
}

/**
 * `beforeSend` for every Sentry SDK (web, API, workers, extension): drops user, cookies, headers, bodies,
 * query strings, extra data and breadcrumb data; scrubs messages and exception values.
 */
export function scrubSentryEvent<T extends SentryLikeEvent>(event: T): T {
  const out: SentryLikeEvent = { ...event };
  delete out.user;
  delete out.extra;
  delete out.contexts;
  if (out.message !== undefined) out.message = scrubString(out.message);
  if (out.request) {
    const url = typeof out.request.url === 'string' ? out.request.url.split('?')[0] : undefined;
    out.request = url === undefined ? {} : { url: scrubString(url) };
  }
  if (out.exception?.values) {
    out.exception = {
      values: out.exception.values.map((v) => ({
        ...(v.type !== undefined ? { type: v.type } : {}),
        ...(v.value !== undefined ? { value: scrubString(v.value) } : {}),
        ...(v.stacktrace !== undefined ? { stacktrace: v.stacktrace } : {}),
      })),
    };
  }
  if (out.breadcrumbs) {
    out.breadcrumbs = out.breadcrumbs.map((b) => ({
      ...(b.message !== undefined ? { message: scrubString(b.message) } : {}),
    }));
  }
  if (out.tags) out.tags = sanitizeValue(out.tags) as Record<string, unknown>;
  return out as T;
}

export interface SentryInit {
  dsn: string;
  environment: string;
  release: string;
  sendDefaultPii: false;
  tracesSampleRate: number;
  beforeSend: typeof scrubSentryEvent;
}

/** Options to pass to `Sentry.init` in each app; PII is never sent by default. */
export function sentryOptions(opts: {
  dsn: string;
  environment: string;
  release: string;
}): SentryInit {
  return {
    ...opts,
    sendDefaultPii: false,
    tracesSampleRate: opts.environment === 'prod' ? 0.1 : 1,
    beforeSend: scrubSentryEvent,
  };
}
