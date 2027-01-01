/**
 * T-855: the US Department of Labor's published labor condition disclosure files (LCA, H-1B and the like), read
 * into one public, dated count per employer: how many certified filings, for which kinds of role, in which year.
 * A count of filings is history, not a promise; nothing here ranks a person or reaches a model.
 */
import { employerKey } from './normalize.js';

export interface DisclosureSource {
  /** Fiscal year of the file, e.g. 2024. */
  readonly year: number;
  /** The file's own name as the Department publishes it. */
  readonly fileName: string;
  /** Where the file is published. */
  readonly fileUrl: string;
}

export interface KindCount {
  /** Two-digit SOC major group. */
  readonly group: string;
  readonly label: string;
  readonly count: number;
}

export interface Signal extends DisclosureSource {
  /** Id of the employer in this register: its key and the state the file gives for it. */
  readonly id: string;
  /** `employerKey` of the name. Two ids can share a key; a match to either shows nothing. */
  readonly key: string;
  /** The name as most often written in the file. */
  readonly name: string;
  readonly certified: number;
  /** The three most common kinds of role. */
  readonly kinds: readonly KindCount[];
}

export interface DisclosureRow {
  readonly employerName: string;
  readonly caseStatus: string;
  readonly visaClass: string;
  readonly socCode: string;
  /** The employer's state in the file, or ''. */
  readonly state: string;
}

export const SOC_GROUPS: Readonly<Record<string, string>> = {
  '11': 'Management',
  '13': 'Business and finance',
  '15': 'Computer and math',
  '17': 'Architecture and engineering',
  '19': 'Science',
  '21': 'Community and social service',
  '23': 'Legal',
  '25': 'Education',
  '27': 'Arts, design and media',
  '29': 'Healthcare practitioners',
  '41': 'Sales',
  '43': 'Office and administration',
};

const VISA = new Set(['H-1B', 'H-1B1 CHILE', 'H-1B1 SINGAPORE', 'E-3 AUSTRALIAN']);

/** Only a filing the Department certified counts; withdrawn, denied and pending ones do not. */
const certifiedRow = (r: DisclosureRow): boolean =>
  r.caseStatus.trim().toUpperCase() === 'CERTIFIED' && VISA.has(r.visaClass.trim().toUpperCase());

export function aggregateDisclosure(
  rows: Iterable<DisclosureRow>,
  source: DisclosureSource,
): Signal[] {
  interface Tally {
    names: Map<string, number>;
    kinds: Map<string, number>;
    n: number;
  }
  const by = new Map<string, Tally>();
  for (const r of rows) {
    if (!certifiedRow(r)) continue;
    const key = employerKey(r.employerName);
    if (key === null) continue;
    const id = `${key}|${r.state.trim().toUpperCase()}`;
    const e: Tally = by.get(id) ?? {
      names: new Map<string, number>(),
      kinds: new Map<string, number>(),
      n: 0,
    };
    e.n += 1;
    const name = r.employerName.trim();
    e.names.set(name, (e.names.get(name) ?? 0) + 1);
    const group = /^\d{2}/.exec(r.socCode.trim())?.[0] ?? '';
    e.kinds.set(group, (e.kinds.get(group) ?? 0) + 1);
    by.set(id, e);
  }
  return [...by.entries()]
    .map(([id, e]) => ({
      ...source,
      id,
      key: id.split('|')[0] ?? id,
      name:
        [...e.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
        id,
      certified: e.n,
      kinds: [...e.kinds.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([group, count]) => ({ group, label: SOC_GROUPS[group] ?? 'Other', count })),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** CSV as RFC 4180 has it: quoted cells may hold commas, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  const cells = /("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n|\n|\r|$)/gy;
  for (;;) {
    const m = cells.exec(text);
    if (m === null) break;
    const raw = m[1] ?? '';
    row.push(raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw);
    const end = m[2] ?? '';
    if (end !== ',') {
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    }
    if (end === '' || cells.lastIndex >= text.length) break;
  }
  return rows;
}

const COLUMNS = {
  employerName: 'EMPLOYER_NAME',
  caseStatus: 'CASE_STATUS',
  visaClass: 'VISA_CLASS',
  socCode: 'SOC_CODE',
} as const;
/** Not every year's file has it. */
const STATE_COLUMN = 'EMPLOYER_STATE';

/** The rows of a disclosure CSV; throws when a column this reading needs is missing (a changed file is loud). */
export function readDisclosureCsv(text: string): DisclosureRow[] {
  const [header = [], ...rows] = parseCsv(text);
  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([field, column]) => {
      const i = header.findIndex((h) => h.trim().toUpperCase() === column);
      if (i < 0) throw new Error(`disclosure file has no ${column} column`);
      return [field, i];
    }),
  ) as Record<keyof typeof COLUMNS, number>;
  const stateAt = header.findIndex((h) => h.trim().toUpperCase() === STATE_COLUMN);
  return rows.map((r) => ({
    state: stateAt < 0 ? '' : (r[stateAt] ?? ''),
    employerName: r[at.employerName] ?? '',
    caseStatus: r[at.caseStatus] ?? '',
    visaClass: r[at.visaClass] ?? '',
    socCode: r[at.socCode] ?? '',
  }));
}
