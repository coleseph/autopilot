import { scrubString } from './redact.js';

export interface SerializedError {
  name: string;
  code?: string;
  message: string;
  constraint?: string;
  issues?: { path: string; code: string }[];
  cause?: SerializedError;
  stack?: string;
}

function asRecord(e: unknown): Record<string, unknown> {
  return typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : {};
}

/**
 * Serializes an error without row values: Postgres `detail`/`where` and Zod `received` are
 * dropped, messages are scrubbed, and stacks appear only outside production.
 */
export function serializeError(
  err: unknown,
  options: { env?: string } = {},
  depth = 0,
): SerializedError {
  if (!(err instanceof Error)) return { name: 'NonError', message: scrubString(String(err)) };
  const r = asRecord(err);
  const out: SerializedError = { name: err.name, message: scrubString(err.message) };
  if (typeof r['code'] === 'string') out.code = r['code'];
  // Postgres messages can embed row values; keep only the SQLSTATE and constraint.
  if (typeof r['code'] === 'string' && /^[0-9A-Z]{5}$/.test(r['code']))
    out.message = 'database error';
  if (typeof r['constraint'] === 'string') out.constraint = r['constraint'];
  if (Array.isArray(r['issues'])) {
    out.issues = (r['issues'] as unknown[]).slice(0, 20).map((i) => {
      const ir = asRecord(i);
      const path = Array.isArray(ir['path']) ? (ir['path'] as unknown[]).join('.') : '';
      return { path, code: typeof ir['code'] === 'string' ? ir['code'] : 'unknown' };
    });
    // Zod embeds the received values in its message; the structured issues above replace it.
    out.message = 'validation failed';
  }
  if (err.cause !== undefined && depth < 3)
    out.cause = serializeError(err.cause, options, depth + 1);
  if (
    (options.env ?? process.env['NODE_ENV']) !== 'prod' &&
    (options.env ?? process.env['NODE_ENV']) !== 'production' &&
    err.stack
  ) {
    // Frames only: the first lines of a stack repeat the message, which may hold values.
    const frames = err.stack.split('\n').filter((l) => l.trimStart().startsWith('at '));
    out.stack = scrubString(frames.join('\n'));
  }
  return out;
}
