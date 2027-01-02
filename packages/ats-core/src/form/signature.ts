/**
 * Field signatures (doc 04 section 6): ATS + normalized label + control family + options digest.
 * `field_mappings` caches signature -> intent, so a model is consulted once per new field shape.
 *
 * Fields whose vendor name is fixed across every job (first_name, EEO, consent) are keyed by
 * that name instead of the label, so the API schema and the hosted page always agree on them.
 * Pure and synchronous: it runs in the extension content script as well as on the server.
 */
// The hash alone, not the core barrel: the step script imports this file and ships to pages (T-754).
import { sha256Hex } from '@autopilot/core/sha256';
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

export const QUESTION_KEY_VERSION = 'q1';
/** Normalized labels up to this length are kept whole in the key; longer ones are digested. */
const QUESTION_KEY_TEXT = 200;

/** As `normalizeLabel`, but never cut at MAX_KEY: a dropped tail word could change the answer. */
function normalizeWhole(text: string): string {
  let s = text
    .slice(0, 2000)
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll('(required)', ' ')
    .trimEnd();
  while (s.endsWith('*')) s = s.slice(0, -1).trimEnd();
  return s.replace(/[^a-z0-9]+/g, ' ').trim();
}

/** The first 16 hex of SHA-256 (64 bits): unlike FNV, no one can craft a long label to meet another. */
function wideDigest(text: string): string {
  return sha256Hex(text).slice(0, 16);
}

/** Vendor-fixed names are short; a longer one keeps its head and a digest, so the key stays bounded. */
const SYSTEM_NAME_MAX = 80;
function boundedName(name: string): string {
  const n = name.toLowerCase();
  return n.length <= SYSTEM_NAME_MAX ? n : `${n.slice(0, SYSTEM_NAME_MAX - 17)}~${wideDigest(n)}`;
}

/**
 * T-956 ask once: the question key, which is the same question on every ATS. It is the signature
 * without the ATS part, with two differences that keep every answer-changing word (build
 * condition 2): the label is never truncated (a long label keeps its first words and a digest of
 * the whole), and the options digest covers every option in full. "Authorized to work in the US"
 * and "...in Canada" get different keys, and so do two option sets that differ in one option.
 * A vendor-fixed name stays vendor-specific, so it never matches another vendor's field.
 */
export function questionKey(
  input: Omit<SignatureInput, 'ats'> & { readonly ats?: FormHost },
): string {
  const label = normalizeWhole(input.label);
  const text =
    label.length <= QUESTION_KEY_TEXT
      ? label
      : `${label.slice(0, QUESTION_KEY_TEXT - 18).trimEnd()}~${wideDigest(label)}`;
  const key =
    input.systemName !== undefined
      ? `@${input.ats ?? 'any'}.${boundedName(input.systemName)}`
      : text;
  const options =
    input.family === 'single' || input.family === 'multi'
      ? [...new Set(input.options.map(normalizeWhole).filter((o) => o !== ''))].sort()
      : [];
  const digest = options.length ? `${wideDigest(options.join('|'))}.${options.length}` : '-';
  return [QUESTION_KEY_VERSION, input.family, key, digest].join(':');
}
