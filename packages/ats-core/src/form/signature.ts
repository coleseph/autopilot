/**
 * Field signatures (doc 04 section 6): ATS + normalized label + control family + options digest.
 * `field_mappings` caches signature -> intent, so a model is consulted once per new field shape.
 *
 * Fields whose vendor name is fixed across every job (first_name, EEO, consent) are keyed by
 * that name instead of the label, so the API schema and the hosted page always agree on them.
 * Pure and synchronous: it runs in the extension content script as well as on the server.
 */
import type { FieldFamily, FormHost } from './schema.js';

export const SIGNATURE_VERSION = 'v1';
const MAX_KEY = 160;

/** Lowercase, ASCII letters and digits, single spaces; drops a trailing required marker. */
export function normalizeLabel(label: string): string {
  // Linear-time only: labels are untrusted page text (no backtracking on repeated characters).
  let s = label
    .slice(0, 2000)
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll('(required)', ' ')
    .trimEnd();
  while (s.endsWith('*')) s = s.slice(0, -1).trimEnd();
  return s
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, MAX_KEY)
    .trim();
}

/** FNV-1a 32-bit, hex. Not a security hash: a digest to keep signatures short. */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export interface SignatureInput {
  readonly ats: FormHost;
  readonly family: FieldFamily;
  /** Set for fields whose name is fixed by the vendor; the label is then ignored. */
  readonly systemName?: string;
  readonly label: string;
  readonly options: readonly string[];
}

export function optionsDigest(family: FieldFamily, options: readonly string[]): string {
  if (family !== 'single' && family !== 'multi') return '-';
  const norm = [...new Set(options.map(normalizeLabel).filter((o) => o !== ''))].sort();
  return norm.length ? fnv1a(norm.join('|')) : '-';
}

export function fieldSignature(input: SignatureInput): string {
  const key =
    input.systemName !== undefined
      ? `@${input.systemName.toLowerCase()}`
      : normalizeLabel(input.label);
  return [
    input.ats,
    SIGNATURE_VERSION,
    input.family,
    key,
    optionsDigest(input.family, input.options),
  ].join(':');
}
