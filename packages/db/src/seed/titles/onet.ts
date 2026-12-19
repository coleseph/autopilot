/**
 * O*NET database reader (T-201). O*NET is published by USDOL/ETA under CC BY 4.0,
 * so every imported row carries an attribution tag and the app shows the notice
 * from ONET_ATTRIBUTION wherever the catalog is credited.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const ONET_VERSION = '31.1';
export const ONET_ATTRIBUTION_TAG = `onet-${ONET_VERSION}-cc-by-4.0`;
export const OVERLAY_ATTRIBUTION_TAG = 'autopilot-overlay';

export const ONET_FILES = {
  occupations: 'Occupation Data.txt',
  alternate: 'Alternate Titles.txt',
  reported: 'Sample of Reported Titles.txt',
} as const;

export type OnetTitleKind = 'onet-occupation' | 'onet-alternate' | 'onet-reported';

export interface OnetTitle {
  readonly code: string;
  readonly title: string;
  readonly kind: OnetTitleKind;
}

/** Parses a tab-separated O*NET text file into rows keyed by header name. */
export function parseTsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = (lines[0] ?? '').split('\t').map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    const cells = line.split('\t');
    const row: Record<string, string> = {};
    header.forEach((h, i) => {
      row[h] = (cells[i] ?? '').trim();
    });
    rows.push(row);
  }
  return rows;
}

function column(row: Record<string, string>, ...names: string[]): string {
  for (const n of names) {
    const v = row[n];
    if (v !== undefined && v !== '') return v;
  }
  return '';
}

/** Titles from the three O*NET files; rows without a code or title are skipped. */
export function readOnetTitles(files: {
  occupations?: string;
  alternate?: string;
  reported?: string;
}): OnetTitle[] {
  const out: OnetTitle[] = [];
  const push = (rows: Record<string, string>[], kind: OnetTitleKind, titleCols: string[]) => {
    for (const row of rows) {
      const code = column(row, 'O*NET-SOC Code');
      const title = column(row, ...titleCols);
      if (code !== '' && title !== '') out.push({ code, title, kind });
    }
  };
  if (files.occupations !== undefined) {
    push(parseTsv(files.occupations), 'onet-occupation', ['Title']);
  }
  if (files.alternate !== undefined) {
    push(parseTsv(files.alternate), 'onet-alternate', ['Alternate Title']);
  }
  if (files.reported !== undefined) {
    push(parseTsv(files.reported), 'onet-reported', ['Reported Job Title']);
  }
  return out;
}

/** Reads the O*NET text files from a directory (missing files are an error). */
export async function readOnetDirectory(dir: string): Promise<OnetTitle[]> {
  const read = (name: string) => readFile(path.join(dir, name), 'utf8');
  const [occupations, alternate, reported] = await Promise.all([
    read(ONET_FILES.occupations),
    read(ONET_FILES.alternate),
    read(ONET_FILES.reported),
  ]);
  return readOnetTitles({ occupations, alternate, reported });
}

/** Download URL for one O*NET text file of the pinned release. */
export function onetDownloadUrl(file: string): string {
  const folder = `db_${ONET_VERSION.replace('.', '_')}_text`;
  return `https://www.onetcenter.org/dl_files/database/${folder}/${encodeURIComponent(file)}`;
}

/** Downloads the three files into dir (used by the seed CLI with --download). */
export async function downloadOnet(dir: string): Promise<void> {
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  for (const file of Object.values(ONET_FILES)) {
    const res = await fetch(onetDownloadUrl(file));
    if (!res.ok) throw new Error(`O*NET download failed (${res.status}): ${file}`);
    await writeFile(path.join(dir, file), Buffer.from(await res.arrayBuffer()));
  }
}

/** Notice shown on the attribution page (CC BY 4.0 requires credit and a modification note). */
export const ONET_ATTRIBUTION = [
  `This product includes information from the O*NET ${ONET_VERSION} Database by the U.S. Department of Labor, Employment and Training Administration (USDOL/ETA). Used under the CC BY 4.0 license.`,
  'O*NET® is a trademark of USDOL/ETA.',
  'Autopilot has modified all or some of this information: titles are normalised, grouped into title families and combined with a curated list of modern job titles. USDOL/ETA has not approved, endorsed, or tested these modifications.',
].join(' ');
