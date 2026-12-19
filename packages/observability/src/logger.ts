/** The only logger in the repo (T-105 design section 2). JSON lines, classification-driven redaction. */
import { pino, type DestinationStream } from 'pino';
import { serializeError } from './errors.js';
import type { LogFields, SafeKey } from './fields.js';
import { redactFields, scrubString } from './redact.js';
import { currentSpanId, currentTraceId } from './tracing.js';

export type Level = 'debug' | 'info' | 'warn' | 'error';

/** Accepts only string literals: a message built with interpolation has type `string` and fails to compile. */
export type LiteralMessage<M extends string> = string extends M ? never : M;

export interface Logger {
  debug<M extends string>(msg: LiteralMessage<M>, fields?: LogFields): void;
  info<M extends string>(msg: LiteralMessage<M>, fields?: LogFields): void;
  warn<M extends string>(msg: LiteralMessage<M>, fields?: LogFields): void;
  error<M extends string>(msg: LiteralMessage<M>, fields?: LogFields & { err?: unknown }): void;
  child(bindings: Partial<Record<SafeKey, string>>): Logger;
}

export interface LoggerOptions {
  service: 'api' | 'workers' | 'web' | 'extension';
  env: string;
  version: string;
  level?: Level;
  /** Test seam; defaults to stdout. */
  destination?: DestinationStream;
}

function build(base: pino.Logger, env: string, bindings: Record<string, unknown>): Logger {
  const emit = (level: Level, msg: string, fields?: LogFields & { err?: unknown }): void => {
    const out: Record<string, unknown> = { ...bindings, ...redactFields(fields) };
    if (fields?.err !== undefined) out['err'] = serializeError(fields.err, { env });
    base[level](out, scrubString(msg));
  };
  return {
    debug: (msg, f) => {
      emit('debug', msg, f);
    },
    info: (msg, f) => {
      emit('info', msg, f);
    },
    warn: (msg, f) => {
      emit('warn', msg, f);
    },
    error: (msg, f) => {
      emit('error', msg, f);
    },
    child: (b) => build(base, env, { ...bindings, ...redactFields(b) }),
  };
}

export function createLogger(options: LoggerOptions): Logger {
  const base = pino(
    {
      level: options.level ?? 'info',
      base: { service: options.service, env: options.env, version: options.version },
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      formatters: { level: (label) => ({ level: label }) },
      mixin: () => ({
        traceId: currentTraceId() ?? undefined,
        spanId: currentSpanId() ?? undefined,
      }),
    },
    options.destination,
  );
  return build(base, options.env, {});
}
