import { createHash } from 'node:crypto';
import { fromHex, hamming, simhash, toHex } from './simhash.js';

/**
 * Dedupe fingerprint (T-307): `<block>:<simhash>`. The block is a hash of company, normalized
 * title and location, so only postings for the same role in the same place are ever compared.
 * Different locations or titles never merge, which keeps false merges rare by construction.
 */
const COMPANY_SUFFIX =
  /\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv)\b/g;

export const companyKey = (name: string): string =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(COMPANY_SUFFIX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const titleKey = (normalizedTitle: string): string =>
  normalizedTitle
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export interface LocationPart {
  city?: string | null;
  region?: string | null;
  country?: string | null;
  kind?: 'onsite' | 'hybrid' | 'remote' | null | undefined;
}

const norm = (v: string | null | undefined): string =>
  (v ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** One key per location, sorted and capped so the order a board lists them in does not matter. */
export function locationKey(parts: readonly LocationPart[], rawFallback?: string | null): string {
  const keys = parts
    .map((p) =>
      p.kind === 'remote'
        ? `remote:${norm(p.country)}`
        : `${norm(p.city)}|${norm(p.region)}|${norm(p.country)}`,
    )
    .filter((k) => k !== '||' && k !== 'remote:');
  if (keys.length === 0) return `raw:${norm(rawFallback)}`;
  return [...new Set(keys)].sort().slice(0, 5).join(';');
}

export interface FingerprintInput {
  company: string;
  normalizedTitle: string;
  locations: readonly LocationPart[];
  rawLocation?: string | null;
  description: string;
}

export interface Fingerprint {
  block: string;
  simhash: bigint;
  /** The stored column value. */
  value: string;
}

export function blockKey(i: Omit<FingerprintInput, 'description'>): string {
  const material = [
    companyKey(i.company),
    titleKey(i.normalizedTitle),
    locationKey(i.locations, i.rawLocation),
  ].join('\u0001');
  return createHash('sha256').update(material).digest('hex').slice(0, 16);
}

export function fingerprint(i: FingerprintInput): Fingerprint {
  const block = blockKey(i);
  const sh = simhash(i.description);
  return { block, simhash: sh, value: `${block}:${toHex(sh)}` };
}

export function parseFingerprint(value: string): { block: string; simhash: bigint } | null {
  const m = /^([0-9a-f]{16}):([0-9a-f]{16})$/.exec(value);
  return m ? { block: m[1] as string, simhash: fromHex(m[2] as string) } : null;
}

/** Postings in the same block whose descriptions differ in at most this many of 64 bits (labelled set: reposts with light edits reach 7, unrelated postings never come under 10) are the same posting. */
export const DUPLICATE_MAX_DISTANCE = 6;

export function sameJob(a: string, b: string): boolean {
  const x = parseFingerprint(a);
  const y = parseFingerprint(b);
  return (
    x !== null &&
    y !== null &&
    x.block === y.block &&
    hamming(x.simhash, y.simhash) <= DUPLICATE_MAX_DISTANCE
  );
}
