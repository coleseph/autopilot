/**
 * Import of the CC BY 4.0 ATS company directory (LastRound AI, doc 02). Attribution must stay
 * visible wherever the data is shown (`DIRECTORY_ATTRIBUTION`). The parser is tolerant about
 * column names (JSON array or CSV) but strict about values: unknown ATS kinds and malformed
 * slugs are rejected and counted, never stored.
 */
import { ATS_KINDS, type AtsKind } from '@autopilot/contracts';
import { SLUG, type BoardInput, type RegistryStore, type UpsertResult } from './types.js';

export const DIRECTORY_ATTRIBUTION =
  'ATS company directory by LastRound AI, licensed CC BY 4.0 (https://datahub.io/lastroundai-hiring-data/lastroundai-hiring-data/ats-directory)';

export const MAX_DIRECTORY_BYTES = 20 * 1024 * 1024;
const NAME_KEYS = ['company', 'company_name', 'name'];
const ATS_KEYS = ['ats', 'ats_type', 'platform', 'provider'];
const SLUG_KEYS = ['slug', 'board_slug', 'board_token', 'token', 'board'];
const DOMAIN_KEYS = ['domain', 'website', 'company_domain'];

export interface DirectoryParse {
  readonly entries: readonly BoardInput[];
  readonly rejected: readonly { readonly row: number; readonly reason: string }[];
  readonly duplicates: number;
}

/** Lowercase, drop punctuation and legal suffixes: "Acme, Inc." and "ACME" match. */
export function normalizeCompanyName(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w !== '');
  const suffixes = new Set(['inc', 'llc', 'ltd', 'corp', 'corporation', 'co', 'gmbh', 'plc']);
  while (words.length > 1 && suffixes.has(words[words.length - 1] ?? '')) words.pop();
  return words.join(' ');
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"' && text.charAt(i + 1) === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text.charAt(i + 1) === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

function records(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    const data: unknown = JSON.parse(trimmed);
    if (!Array.isArray(data)) throw new Error('directory JSON must be an array');
    return data.map((d) =>
      typeof d === 'object' && d !== null ? (d as Record<string, unknown>) : {},
    );
  }
  const [header, ...rows] = csvRows(trimmed);
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ''])));
}

function pick(rec: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return undefined;
}

function domainOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const host = new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase();
    return host.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

export function parseDirectory(text: string): DirectoryParse {
  if (text.length > MAX_DIRECTORY_BYTES) throw new Error('directory file is too large');
  const entries: BoardInput[] = [];
  const rejected: { row: number; reason: string }[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  records(text).forEach((rec, i) => {
    const company = pick(rec, NAME_KEYS);
    const atsRaw = pick(rec, ATS_KEYS)?.toLowerCase();
    const slugRaw = pick(rec, SLUG_KEYS);
    if (company === undefined || company.length > 200)
      return void rejected.push({ row: i, reason: 'company' });
    if (!atsRaw || !(ATS_KINDS as readonly string[]).includes(atsRaw)) {
      return void rejected.push({ row: i, reason: 'ats' });
    }
    if (slugRaw === undefined || !SLUG.test(slugRaw))
      return void rejected.push({ row: i, reason: 'slug' });
    const ats = atsRaw as AtsKind;
    const slug = ats === 'ashby' ? slugRaw : slugRaw.toLowerCase();
    const key = `${ats}/${slug}`;
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    entries.push({
      company,
      domain: domainOf(pick(rec, DOMAIN_KEYS)),
      ats,
      slug,
      discoveredVia: 'directory',
    });
  });
  return { entries, rejected, duplicates };
}

export interface SeedSummary extends UpsertResult {
  readonly rejected: number;
  readonly duplicates: number;
}

/** Seeds the registry in batches. Idempotent: re-running adds only new boards. */
export async function seedFromDirectory(
  store: RegistryStore,
  text: string,
  batchSize = 500,
): Promise<SeedSummary> {
  const parsed = parseDirectory(text);
  let created = 0;
  let existing = 0;
  for (let i = 0; i < parsed.entries.length; i += batchSize) {
    const r = await store.upsertBoards(parsed.entries.slice(i, i + batchSize));
    created += r.created;
    existing += r.existing;
  }
  return { created, existing, rejected: parsed.rejected.length, duplicates: parsed.duplicates };
}
