/**
 * T-832: a rehearsal's record as text. `renderReport` is what a run prints and the nightly job
 * shows; `renderCapacity` is the part `pnpm gen:capacity` writes into docs/runbooks/capacity.md
 * from the last recorded run.
 */
import { judge, type Verdict } from './gates.js';
import type { DayRecord, RunRecord } from './record.js';

const n = (v: number): string => Math.round(v).toLocaleString('en-US');
const pct = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`;
const mb = (bytes: number): string => `${n(bytes / 1_048_576)} MB`;

function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

export function verdictTable(verdicts: readonly Verdict[]): string {
  return table(
    ['Measure', 'Target', 'Measured', 'Result'],
    verdicts.map((v) => [
      v.name,
      v.target,
      v.value,
      v.gate ? (v.pass ? 'pass' : '**fail**') : v.pass ? 'watch: met' : 'watch: not met',
    ]),
  );
}

function coverageTable(day1: DayRecord, last: DayRecord): string {
  return table(
    ['Hiring system', 'Listed', 'Stored after day 1', 'Listed at the end', 'Stored', 'Searchable'],
    last.coverage.map((c) => {
      const first = day1.coverage.find((x) => x.ats === c.ats);
      return [
        c.ats,
        n(first?.listed ?? 0),
        `${n(first?.stored ?? 0)} (${pct(first?.stored ?? 0, first?.listed ?? 0)})`,
        n(c.listed),
        `${n(c.stored)} (${pct(c.stored, c.listed)})`,
        `${n(c.searchable)} (${pct(c.searchable, c.listed)})`,
      ];
    }),
  );
}

function freshnessTable(last: DayRecord): string {
  return table(
    ['Hiring system', 'Boards', 'Read inside twice their cadence', 'Paused', 'Address gone'],
    last.freshness.map((f) => [
      f.ats,
      n(f.boards),
      `${n(f.fresh)} (${pct(f.fresh, f.boards)})`,
      n(f.paused),
      n(f.dead),
    ]),
  );
}

function hostTable(record: RunRecord, last: DayRecord): string {
  const hours = record.days.length * 24;
  return table(
    [
      'Host',
      'Requests',
      'Mean an hour',
      'Busiest hour',
      'Budget an hour',
      'Busiest window',
      'Budget a window',
    ],
    last.hosts.map((h) => [
      h.host.includes(' ') ? h.host : `\`${h.host}\``,
      n(h.requests),
      n(h.requests / hours),
      n(h.peakHour),
      n(h.perHour),
      n(h.peakWindow),
      n(h.perWindow),
    ]),
  );
}

function tableTable(record: RunRecord, day1: DayRecord, last: DayRecord): string {
  const upkeepDays = Math.max(1, record.days.length - 1);
  return table(
    ['Table', 'Rows', 'Size', 'Written in the first day', 'Written per day of upkeep'],
    last.tables.map((t) => {
      const first = day1.tables.find((x) => x.table === t.table);
      const all = t.inserted + t.updated + t.deleted;
      const early = (first?.inserted ?? 0) + (first?.updated ?? 0) + (first?.deleted ?? 0);
      return [
        `\`${t.table}\``,
        n(t.rows),
        mb(t.bytes),
        n(early),
        record.days.length > 1 ? n((all - early) / upkeepDays) : 'n/a',
      ];
    }),
  );
}

function dayTable(record: RunRecord): string {
  return table(
    [
      'Day',
      'Listed',
      'Open jobs',
      'Searchable',
      'Closed',
      'Details waiting',
      'Requests',
      'Database',
      'Real time',
    ],
    record.days.map((d) => [
      String(d.day),
      n(d.listed),
      n(d.totals.openJobs),
      n(d.totals.searchable),
      n(d.totals.closedJobs),
      n(d.totals.detailsWaiting),
      n(d.requests['all'] ?? 0),
      mb(d.totals.databaseBytes),
      `${n(d.realSeconds / 60)} min`,
    ]),
  );
}

function size(record: RunRecord): string {
  const last = record.days.at(-1);
  const boards = last === undefined ? 0 : last.freshness.reduce((a, f) => a + f.boards, 0);
  return `${n(boards)} boards, ${String(record.days.length)} simulated days, seed ${String(record.seed)}`;
}

/** The tables of the capacity document: what the crawler asked of each host and of the database. */
export function renderCapacity(record: RunRecord): string {
  const day1 = record.days[0];
  const last = record.days.at(-1);
  if (day1 === undefined || last === undefined) return 'No run recorded.';
  const p = last.processing;
  return [
    `Recorded run: ${size(record)}.`,
    verdictTable(judge(record)),
    '#### Postings by hiring system',
    coverageTable(day1, last),
    '#### Boards read on time',
    freshnessTable(last),
    '#### Requests per host, counted by the hosts',
    hostTable(record, last),
    '#### Day by day',
    dayTable(record),
    '#### Rows written and size, largest tables',
    tableTable(record, day1, last),
    '#### Steps after the crawl',
    `The fixed rules read ${n(p.rulesRead)} jobs and the duplicate step gave ${n(p.rolesGiven)} their role, in ${n(p.realMs / 60_000)} minutes of real time (${n(p.realMsFirstDay / 60_000)} for the first day). That real time was added to the simulated clock, so slow processing shows here as late jobs and a slow night can be told from a red one. Jobs set aside by a step, counted once per try: ${n(p.setAside)}.`,
  ].join('\n\n');
}

function counts(title: string, values: Readonly<Record<string, number>>): string {
  const rows = Object.entries(values).map(([k, v]) => `${k} ${n(v)}`);
  return `**${title}:** ${rows.length === 0 ? 'none' : rows.join(', ')}.`;
}

export function renderReport(record: RunRecord): string {
  const last = record.days.at(-1);
  const head = `# Crawl rehearsal${record.fault === null ? '' : ` with the planted fault \`${record.fault}\``}`;
  if (last === undefined) return head;
  return [
    head,
    ...(record.stalled === null
      ? []
      : [
          `**The run did not come to its end.** It was stopped after ${String(record.stalled.realMinutes)} real minutes, at simulated hour ${String(record.stalled.simulatedHour)}. The figures below are what was true at that moment.`,
        ]),
    renderCapacity(record),
    '#### What happened on the way',
    counts('Refreshes and events', last.outcomes),
    counts('Asked of the fake internet', last.requests),
    counts('Faults it served', last.faults),
    `**Quarantined postings:** ${n(last.totals.quarantined)}. **Roles:** ${n(last.totals.roles)}.`,
    `**Removed postings old enough to judge:** ${n(last.closing.removed)}; closed ${n(last.closing.closed)}, within 24 hours ${n(last.closing.within24h)}, within 36 hours ${n(last.closing.within36h)}.`,
  ].join('\n\n');
}
