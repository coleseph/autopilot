/**
 * Value shaping (T-404 section 4.5): maps a canonical stored value to what the field accepts.
 * No model is involved. `ok: false` becomes needs_you/option_unmapped.
 */
import { normalizeLoose } from '../experience/normalize.js';
import type { FieldShape } from './types.js';

export type Canonical = string | number | boolean | readonly string[];
export type Fit = { readonly ok: true; readonly value: Canonical } | { readonly ok: false };

const YES = new Set([
  'yes',
  'y',
  'true',
  'i am',
  'i do',
  'i have',
  'yes i am',
  'yes i do',
  'yes i have',
  'yes i will',
]);
const NO = new Set([
  'no',
  'n',
  'false',
  'i am not',
  'i do not',
  'i dont',
  'i have not',
  'no i am not',
  'no i do not',
  'no i will not',
]);
const DECLINE = new Set([
  'decline',
  'prefer not to say',
  'prefer not to answer',
  'decline to self identify',
  'decline to self-identify',
  'i dont wish to answer',
  'i do not wish to answer',
  'i prefer not to say',
  'i choose not to disclose',
  'choose not to disclose',
  'i dont wish to disclose',
  'i do not want to answer',
]);

const norm = (s: string): string =>
  normalizeLoose(s)
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

function one(
  options: readonly string[],
  pred: (n: string) => boolean,
  raw: (o: string) => boolean = () => true,
): Fit {
  const hits = options.filter((o) => pred(norm(o)) && raw(o));
  const only = hits.length === 1 ? hits[0] : undefined;
  return only === undefined ? { ok: false } : { ok: true, value: only };
}

function mapScalar(value: string, options: readonly string[]): Fit {
  const v = norm(value);
  const exact = options.filter((o) => norm(o) === v);
  if (exact.length === 1 && exact[0] !== undefined) return { ok: true, value: exact[0] };
  if (v === 'yes') return one(options, (n) => YES.has(n));
  if (v === 'no') return one(options, (n) => NO.has(n));
  // Only a stored decline maps to a decline-style option, and only that way round.
  if (v === 'decline') return one(options, (n) => DECLINE.has(n));
  const num = Number(v);
  if (v !== '' && Number.isFinite(num))
    return one(
      options,
      () => true,
      (o) => rangeContains(o.toLowerCase(), num),
    );
  return { ok: false };
}

/** `3-5`, `5+`, `less than 1`, `1 to 3 years` against a number. */
function rangeContains(label: string, n: number): boolean {
  const nums = label.match(/\d+(?:\.\d+)?/gu)?.map(Number) ?? [];
  const [a, b] = nums;
  if (a === undefined) return false;
  if (/(?:less than|under|below|fewer than)/u.test(label)) return n < a;
  if (/(?:\+|or more|more than|over|at least)/u.test(label) && b === undefined) {
    return /more than|over/u.test(label) ? n > a : n >= a;
  }
  if (b !== undefined) return n >= a && n <= b;
  return n === a;
}

/** Linear check: one '@', no whitespace, non-empty local part, a dot inside the domain. */
function looksLikeEmail(v: string): boolean {
  if (v.length > 320 || /\s/u.test(v)) return false;
  const at = v.indexOf('@');
  if (at < 1 || at !== v.lastIndexOf('@')) return false;
  const domain = v.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

export function fitToField(
  field: Pick<FieldShape, 'type' | 'options' | 'maxLength'>,
  value: Canonical,
): Fit {
  const options = field.options ?? [];
  switch (field.type) {
    case 'yes_no':
    case 'single_select': {
      if (typeof value !== 'string' && typeof value !== 'boolean' && typeof value !== 'number')
        return { ok: false };
      const v = typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value);
      if (options.length === 0)
        return field.type === 'yes_no' && (v === 'yes' || v === 'no')
          ? { ok: true, value: v }
          : { ok: false };
      return mapScalar(v, options);
    }
    case 'multi_select': {
      const values = typeof value === 'object' ? value : [String(value)];
      const out: string[] = [];
      for (const v of values) {
        const r = mapScalar(v, options);
        if (!r.ok || typeof r.value !== 'string') return { ok: false };
        out.push(r.value);
      }
      return { ok: true, value: out };
    }
    case 'number':
    case 'money': {
      if (typeof value === 'object' || typeof value === 'boolean') return { ok: false };
      const n = Number(value);
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
    }
    case 'text':
    case 'long_text': {
      if (typeof value !== 'string') return { ok: false };
      // A user's words are never truncated.
      return field.maxLength !== undefined && value.length > field.maxLength
        ? { ok: false }
        : { ok: true, value };
    }
    case 'email':
      return typeof value === 'string' && looksLikeEmail(value)
        ? { ok: true, value }
        : { ok: false };
    case 'url':
      return typeof value === 'string' && /^https?:\/\/\S+$/iu.test(value)
        ? { ok: true, value }
        : { ok: false };
    case 'phone':
      return typeof value === 'string' && (value.match(/\d/gu)?.length ?? 0) >= 7
        ? { ok: true, value }
        : { ok: false };
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
        ? { ok: true, value }
        : { ok: false };
    case 'file':
      return { ok: false };
  }
}
