/**
 * Classification-driven redaction (T-105 design section 2). The logger never guesses a
 * field's class from its name: values are either safe keys or register columns.
 */
import {
  CLIENT_ASSERTION_REJECT_REASONS,
  CSP_DIRECTIVES,
  SECURITY_EVENT_CODES,
} from '@autopilot/contracts';
import { COLUMNS } from './classification.generated.js';
import { SAFE_KEYS, type LogFields } from './fields.js';

export const REDACTED_S2 = '[REDACTED:S2]';
export const S1_TEXT = '[S1-text]';
export const UNSAFE_VALUE = '[unsafe-value]';
export const MAX_STRING = 2048;
export const MAX_ARRAY = 50;
export const MAX_DEPTH = 4;

const SAFE_KEY_SET: ReadonlySet<string> = new Set(SAFE_KEYS);

const member =
  (tokens: readonly string[]): ((v: string) => boolean) =>
  (v) =>
    tokens.includes(v);

/** T-804: a scheme and host (optional port) of an http(s) origin, or one of the report keywords. */
const CSP_BLOCKED_KEYWORDS = ['inline', 'eval', 'data', 'blob', 'about', 'self', 'wasm-eval'];
const CSP_BLOCKED_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]{1,200}(?::\d{1,5})?$/;
/** A route template: lower-case words or exactly `:id` (no digits, so no token fits), no query or fragment. */
const ROUTE_TEMPLATE = /^(?:\/(?:[a-z][a-z-]{0,31}|:id)){0,6}\/?$/;

/**
 * Fields that are kept only when the value passes a closed check (a member of a fixed set, or a
 * strict shape). Free text, or a token from another set, is dropped (and counted as an unknown key):
 * a cause never carries content.
 */
const CLOSED_SET_KEYS: Readonly<Record<string, (v: string) => boolean>> = {
  code: member(SECURITY_EVENT_CODES),
  reason: member(CLIENT_ASSERTION_REJECT_REASONS),
  // T-804 csp_violation: the violated directive, the blocked source (origin or keyword) and the page route.
  directive: member([...CSP_DIRECTIVES, 'other']),
  blocked: (v) =>
    CSP_BLOCKED_KEYWORDS.includes(v) ||
    v === 'browser-extension' ||
    v === 'other' ||
    CSP_BLOCKED_ORIGIN.test(v),
  path: (v) => v.length <= 120 && v.startsWith('/') && ROUTE_TEMPLATE.test(v),
};
const ID_LIKE = /^[\w.:@/-]{1,64}$/;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

let unknownKeys = 0;
/** Counter behind `obs.redaction.unknown_key`; T-112 exports it. */
export function unknownKeyCount(): number {
  return unknownKeys;
}

const PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['jwt', /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g],
  ['bearer', /\bBearer\s+[\w.~+/=-]{8,}/gi],
  ['aws-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['api-key', /\bsk-[a-z]{2,}-[\w-]{8,}/gi],
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['ssn', /\b\d{3}-\d{2}-\d{4}\b/g],
  ['dob', /\b(?:dob|birth\w*)\W{0,3}(?:19|20)\d\d[-/]\d\d[-/]\d\d\b/gi],
  ['phone', /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g],
  ['secret', /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}={0,2}/g],
];

/** Last line of defence: masks common sensitive shapes in any emitted string. UUIDs and ISO timestamps survive. */
export function scrubString(input: string): string {
  let out = input.length > MAX_STRING ? `${input.slice(0, MAX_STRING)}[truncated]` : input;
  for (const [kind, re] of PATTERNS) out = out.replace(re, `[SCRUBBED:${kind}]`);
  return out;
}

function isBinary(v: unknown): boolean {
  return v instanceof Uint8Array || v instanceof ArrayBuffer;
}

/** Scrubs, truncates and depth-limits a value; binary data is dropped (returns undefined). */
export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (isBinary(value) || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[depth-limit]';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY)
      .map((v) => sanitizeValue(v, depth + 1))
      .filter((v) => v !== undefined);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const s = sanitizeValue(v, depth + 1);
    if (s !== undefined) out[k] = s;
  }
  return out;
}

function idLike(v: unknown): boolean {
  if (typeof v === 'number' || typeof v === 'boolean') return true;
  if (v instanceof Date) return true;
  return typeof v === 'string' && (ISO_TS.test(v) || ID_LIKE.test(v));
}

export type Redaction = { readonly emit: false } | { readonly emit: true; readonly value: unknown };
const DROP: Redaction = { emit: false };

/** Applies the section 2.2 policy to one register column value. */
export function redactColumn(column: string, value: unknown): Redaction {
  const entry = (COLUMNS as Record<string, { cls: string; flags: string } | undefined>)[column];
  if (!entry) {
    unknownKeys += 1;
    return DROP;
  }
  const { cls, flags } = entry;
  if (cls === 'S3' || /[EKH]/.test(flags) || isBinary(value)) return DROP;
  if (cls === 'S2') return { emit: true, value: REDACTED_S2 };
  if (cls === 'S1') {
    const ok = !flags.includes('F') && idLike(value);
    return { emit: true, value: ok ? sanitizeValue(value) : S1_TEXT };
  }
  const s = sanitizeValue(value);
  return s === undefined ? DROP : { emit: true, value: s };
}

function safeValue(v: unknown): unknown {
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string' && v.length <= 128 && !/\s/.test(v)) return scrubString(v);
  return UNSAFE_VALUE;
}

/** Turns caller fields into a plain object that is safe to serialize. Unknown keys are dropped and counted. */
export function redactFields(fields: LogFields | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'cols') continue;
    const closed = CLOSED_SET_KEYS[key];
    if (closed !== undefined) {
      if (typeof value === 'string' && closed(value)) out[key] = value;
      else unknownKeys += 1;
      continue;
    }
    if (!SAFE_KEY_SET.has(key)) {
      unknownKeys += 1;
      continue;
    }
    out[key] = safeValue(value);
  }
  const cols = fields.cols;
  if (cols && cols.length > 0) {
    const redacted: Record<string, unknown> = {};
    for (const c of cols) {
      const r = redactColumn(c.column, c.value);
      if (r.emit) redacted[c.column] = r.value;
    }
    if (Object.keys(redacted).length > 0) out['cols'] = redacted;
  }
  return out;
}
