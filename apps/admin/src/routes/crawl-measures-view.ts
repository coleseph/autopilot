/**
 * The measures part of the crawler page (T-828 D6): totals, the four measures with the counts behind
 * every percentage, the 30-day trend, failing boards by reason, the worst boards and the backlogs.
 * Everything is read through `support_crawl_*` functions; the ratios are divided here, by the one
 * function that divides (`crawlRatios`). The state of a measure is said in words, never by colour only.
 * Slugs, hosts and reason codes are untrusted text and go through the `html` template.
 */
import { CRAWL_MEASURES } from '@autopilot/observability/alert-rules';
import {
  crawlRatios,
  type CrawlMeasureRow,
  type CrawlWorstBoard,
  type SupportTx,
} from '@autopilot/db/support';
import { html, raw, type Raw } from '../html.js';

const STALE_AFTER_MS = 30 * 60_000;

const REASON_SAYS: Readonly<Record<string, string>> = {
  http_5xx: 'the site answered with a server error',
  rate_limited: 'the site asked us to slow down',
  refused: 'the site refused the request',
  not_json: 'the answer was not the expected format',
  shape_changed: 'the answer changed shape; the connector needs a fix',
  too_large: 'the answer was larger than the limit',
  connection: 'the connection failed',
  timeout: 'the site did not answer in time',
  board_not_found: 'the board was not found (404 or 410)',
  no_connector: 'we have no connector for this system',
  unexpected: 'an error we have no name for',
};

const pct = (v: number | null): string => (v === null ? 'no data' : `${(v * 100).toFixed(1)}%`);

function state(v: number | null, target: number, alarmBelow: number): string {
  if (v === null) return 'no data';
  if (v >= target) return 'on target';
  return v >= alarmBelow ? 'below target' : 'in the alarm range';
}

const sum = (rows: readonly CrawlMeasureRow[], k: keyof CrawlMeasureRow): number =>
  rows.reduce((n, r) => n + (r[k] as number), 0);

function totals(latest: readonly CrawlMeasureRow[], now: number): Raw {
  const at = latest.reduce((m, r) => Math.max(m, r.hour.getTime()), 0);
  const measured = latest.reduce((m, r) => Math.max(m, r.hour.getTime()), 0);
  const old = at === 0 || now - measured > STALE_AFTER_MS + 3_600_000;
  return html`<h2>Totals</h2>
    <p class="note">
      ${at === 0 ? 'No measure has been written yet.' : `Measured for the hour of ${new Date(at).toISOString()}.`}
      ${old ? 'These numbers are old: the measuring job may have stopped.' : ''}
    </p>
    <table>
      <tr>
        <th>Open jobs</th>
        <td>${String(sum(latest, 'jobsOpen'))}</td>
      </tr>
      <tr>
        <th>Active boards</th>
        <td>${String(sum(latest, 'boardsActive'))}</td>
      </tr>
      <tr>
        <th>Never read</th>
        <td>${String(sum(latest, 'boardsNeverRead'))}</td>
      </tr>
      <tr>
        <th>Failing</th>
        <td>${String(sum(latest, 'boardsFailing'))}</td>
      </tr>
      <tr>
        <th>Paused</th>
        <td>${String(sum(latest, 'boardsPaused'))}</td>
      </tr>
      <tr>
        <th>Open jobs not confirmed for 7 days</th>
        <td>${String(sum(latest, 'jobsUnconfirmed'))}</td>
      </tr>
    </table>`;
}

function measures(latest: readonly CrawlMeasureRow[]): Raw {
  const rows = latest.map((r) => {
    const x = crawlRatios(r);
    const m = CRAWL_MEASURES;
    return html`<tr>
      <td>${r.ats}</td>
      <td>
        ${pct(x.coverage)} (${state(x.coverage, m.coverage.target, m.coverage.alarmBelow)}) ·
        ${String(r.covered)} of ${String(r.listed)} listed
      </td>
      <td>
        ${pct(x.freshness)} (${state(x.freshness, m.freshness.target, m.freshness.alarmBelow)}) ·
        ${String(r.boardsFresh)} of ${String(r.boardsActive)} boards
      </td>
      <td>
        ${pct(x.searchable)} (${state(x.searchable, m.searchable.target, m.searchable.alarmBelow)})
        · ${String(r.searchableWithin)} within an hour, ${String(r.searchableOver)} later,
        ${String(r.searchableWaiting)} waiting
      </td>
      <td>
        ${pct(x.closed)} (${state(x.closed, m.closed.target, m.closed.alarmBelow)}) ·
        ${String(r.closedWithin)} within 36 hours, ${String(r.closedOver)} later,
        ${String(r.closedWaiting)} waiting
      </td>
    </tr>`;
  });
  return html`<h2>The four measures</h2>
    <p class="note">
      Targets: coverage ${pct(CRAWL_MEASURES.coverage.target)}, freshness
      ${pct(CRAWL_MEASURES.freshness.target)}, searchable within an hour
      ${pct(CRAWL_MEASURES.searchable.target)}, closed within 36 hours
      ${pct(CRAWL_MEASURES.closed.target)}. A system with fewer than
      ${String(CRAWL_MEASURES.minBoards)} active boards shows no percentage.
    </p>
    <table>
      <tr>
        <th>System</th>
        <th>Coverage</th>
        <th>Freshness</th>
        <th>Findable</th>
        <th>Closed</th>
      </tr>
      ${rows}
    </table>`;
}

function trend(all: readonly CrawlMeasureRow[], latestHour: number): Raw {
  const days = new Map<string, CrawlMeasureRow[]>();
  for (const r of all) {
    if (r.hour.getTime() === latestHour) continue;
    const day = r.hour.toISOString().slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), r]);
  }
  const rows = [...days.entries()].map(([day, rs]) => {
    const listed = sum(rs, 'listed');
    const active = sum(rs, 'boardsActive');
    return html`<tr>
      <td>${day}</td>
      <td>${String(sum(rs, 'jobsOpen'))}</td>
      <td>${String(listed)}</td>
      <td>${pct(listed > 0 ? sum(rs, 'covered') / listed : null)}</td>
      <td>${pct(active > 0 ? sum(rs, 'boardsFresh') / active : null)}</td>
    </tr>`;
  });
  return html`<h2>Trend, the last hour of each day</h2>
    <table>
      <tr>
        <th>Day</th>
        <th>Open jobs</th>
        <th>Listed</th>
        <th>Coverage</th>
        <th>Freshness</th>
      </tr>
      ${rows}
    </table>`;
}

export async function crawlMeasuresView(tx: SupportTx, now: number): Promise<Raw> {
  const all = await tx.crawlMeasureRows(30);
  const reasons = await tx.crawlFailReasons();
  const worst = await tx.crawlWorstBoards(50);
  const backlogs = await tx.crawlBacklogs();
  const latestHour = all.reduce((m, r) => Math.max(m, r.hour.getTime()), 0);
  const latest = all.filter((r) => r.hour.getTime() === latestHour);
  return html`${totals(latest, now)} ${measures(latest)} ${trend(all, latestHour)}
  ${reasonsView(reasons)} ${worstView(worst)} ${backlogView(backlogs)}`;
}

function reasonsView(
  rs: { ats: string; reason: string; boards: number; since: Date | null }[],
): Raw {
  return html`<h2>Why boards are failing</h2>
    ${
      rs.length === 0
        ? html`<p>No board is failing.</p>`
        : html`<table>
            <tr>
              <th>System</th>
              <th>Reason</th>
              <th>Boards</th>
              <th>Since</th>
              <th>What it means</th>
            </tr>
            ${rs.map(
              (r) =>
                html`<tr>
                  <td>${r.ats}</td>
                  <td><code>${r.reason}</code></td>
                  <td>${String(r.boards)}</td>
                  <td>${r.since === null ? '' : r.since.toISOString()}</td>
                  <td>${REASON_SAYS[r.reason] ?? 'not in the list of reasons'}</td>
                </tr>`,
            )}
          </table>`
    }`;
}

function worstView(ws: readonly CrawlWorstBoard[]): Raw {
  const SAYS = {
    failing: 'failing',
    not_fresh: 'not read lately',
    below_coverage: 'below coverage',
  };
  return html`<h2>Worst boards, by open jobs affected</h2>
    ${
      ws.length === 0
        ? html`<p>None.</p>`
        : html`<table>
            <tr>
              <th>Board</th>
              <th>State</th>
              <th>Jobs affected</th>
            </tr>
            ${ws.map(
              (w) =>
                html`<tr>
                  <td>
                    <a
                      href="/crawl/board?ats=${encodeURIComponent(w.ats)}&slug=${encodeURIComponent(w.slug)}"
                      >${w.ats} / ${w.slug}</a
                    >
                  </td>
                  <td>${SAYS[w.state]}</td>
                  <td>${String(w.affected)}</td>
                </tr>`,
            )}
          </table>`
    }`;
}

function backlogView(bs: readonly { what: string; n: number }[]): Raw {
  return html`<h2>Backlogs</h2>
    <table>
      <tr>
        <th>What</th>
        <th>How many</th>
      </tr>
      ${bs.map(
        (b) =>
          html`<tr>
            <td>${b.what}</td>
            <td>${String(b.n)}</td>
          </tr>`,
      )}
    </table>
    <p class="note">The age of the oldest job at each step after the crawl is not shown yet.</p>
    ${raw('')}`;
}
