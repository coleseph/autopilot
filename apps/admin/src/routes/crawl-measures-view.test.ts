/**
 * The measures part of the crawler page, with made-up rows: every state is said in words, a system with
 * too few boards shows "no data", an empty database says so, and untrusted text is escaped.
 */
import { describe, expect, it } from 'vitest';
import type { CrawlMeasureRow, CrawlWorstBoard, SupportTx } from '@autopilot/db/support';
import { crawlMeasuresView } from './crawl-measures-view.js';

const row = (over: Partial<CrawlMeasureRow>): CrawlMeasureRow => ({
  hour: new Date('2027-01-02T10:00:00Z'),
  ats: 'greenhouse',
  boardsActive: 100,
  boardsNeverRead: 1,
  boardsFresh: 96,
  boardsPaused: 2,
  boardsFailing: 3,
  boardsCutOff: 0,
  listed: 1000,
  elsewhere: 0,
  stored: 990,
  covered: 990,
  leftover: 0,
  jobsOpen: 5000,
  jobsUnconfirmed: 7,
  quarantined: 0,
  detailsWaiting: 0,
  searchableWithin: 96,
  searchableOver: 4,
  searchableWaiting: 0,
  closedWithin: 96,
  closedOver: 4,
  closedWaiting: 0,
  listedNowCohort: 100,
  listedThenCohort: 100,
  ...over,
});

function tx(parts: {
  rows?: CrawlMeasureRow[];
  reasons?: { ats: string; reason: string; boards: number; since: Date | null }[];
  worst?: CrawlWorstBoard[];
  backlogs?: { what: string; n: number }[];
}): SupportTx {
  return {
    crawlMeasureRows: () => Promise.resolve(parts.rows ?? []),
    crawlFailReasons: () => Promise.resolve(parts.reasons ?? []),
    crawlWorstBoards: () => Promise.resolve(parts.worst ?? []),
    crawlBacklogs: () => Promise.resolve(parts.backlogs ?? []),
  } as unknown as SupportTx;
}

const text = async (p: Parameters<typeof tx>[0], now = Date.parse('2027-01-02T10:10:00Z')) =>
  (await crawlMeasuresView(tx(p), now)).value;

describe('the measures view', () => {
  it('says so when no measure has been written, and that nothing fails', async () => {
    const out = await text({});
    expect(out).toContain('No measure has been written yet.');
    expect(out).toContain('the measuring job may have stopped');
    expect(out).toContain('No board is failing.');
    expect(out).toContain('None.');
  });

  it('says the state of each measure in words, and "no data" under the board minimum', async () => {
    const out = await text({
      rows: [
        row({ ats: 'greenhouse' }),
        row({
          ats: 'lever',
          covered: 900,
          boardsFresh: 92,
          searchableWithin: 85,
          searchableOver: 15,
        }),
        row({ ats: 'ashby', covered: 500, boardsFresh: 50, closedWithin: 1, closedOver: 99 }),
        row({ ats: 'tiny', boardsActive: 3 }),
        row({ ats: 'older', hour: new Date('2027-01-01T23:00:00Z'), listed: 0, boardsActive: 0 }),
        row({ ats: 'older', hour: new Date('2027-01-01T10:00:00Z') }),
      ],
    });
    expect(out).toContain('on target');
    expect(out).toContain('below target');
    expect(out).toContain('in the alarm range');
    expect(out).toContain('no data');
    expect(out).toContain('2027-01-01');
    expect(out).not.toContain('the measuring job may have stopped');
  });

  it('marks numbers as old once the measuring job has been quiet for over an hour and a half', async () => {
    const out = await text({ rows: [row({})] }, Date.parse('2027-01-02T13:00:00Z'));
    expect(out).toContain('These numbers are old');
  });

  it('names a failing reason, says what an unknown one means, and escapes what a site could send', async () => {
    const out = await text({
      reasons: [
        {
          ats: 'greenhouse',
          reason: 'http_5xx',
          boards: 4,
          since: new Date('2027-01-01T00:00:00Z'),
        },
        { ats: 'lever', reason: '<script>x</script>', boards: 1, since: null },
      ],
      worst: [
        { ats: 'greenhouse', slug: 'a&b', state: 'failing', affected: 12 },
        { ats: 'lever', slug: 'c', state: 'not_fresh', affected: 3 },
        { ats: 'ashby', slug: 'd', state: 'below_coverage', affected: 1 },
      ] as CrawlWorstBoard[],
      backlogs: [{ what: 'details waiting', n: 9 }],
    });
    expect(out).toContain('the site answered with a server error');
    expect(out).toContain('not in the list of reasons');
    expect(out).not.toContain('<script>');
    expect(out).toContain('a%26b');
    expect(out).toContain('not read lately');
    expect(out).toContain('below coverage');
    expect(out).toContain('details waiting');
  });
});
