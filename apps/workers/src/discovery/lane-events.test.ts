/**
 * T-822: what a lane reports about unreadable postings. A listing that is mostly unreadable is
 * reported once per failed board under its hiring system, so the alarm is one per system (the
 * metric's only dimension), never one per board.
 */
import { CRAWL_SHAPE_VENDORS } from '@autopilot/observability/alert-rules';
import { boardConnectors, SHAPE_CHANGED, type BoardOutcome } from '@autopilot/sources';
import { describe, expect, it } from 'vitest';
import { reportPostings, type LaneEvent } from './lane-loop.js';

const NEXT = { intervalS: 3600, dueInS: 3600 };
const ok = (extra: Partial<Extract<BoardOutcome, { status: 'ok' }>> = {}): BoardOutcome => ({
  status: 'ok',
  etag: null,
  lastModified: null,
  listingHash: 'h',
  changed: true,
  jobs: 99,
  unchanged: 0,
  details: 0,
  swept: false,
  next: NEXT,
  ...extra,
});

function report(ats: string, outcome: BoardOutcome): LaneEvent[] {
  const events: LaneEvent[] = [];
  reportPostings({ onEvent: (e) => events.push(e) }, 'ats_feed', ats, outcome);
  return events;
}

describe('T-822 AC 4: a shape change is reported per hiring system', () => {
  it('names only the hiring system, whichever board failed', () => {
    const failed: BoardOutcome = {
      status: 'failed',
      error: SHAPE_CHANGED,
      reason: 'shape_changed',
    };
    const events = ['a', 'b', 'c'].flatMap(() => report('lever', failed));
    expect(events).toEqual(
      Array.from({ length: 3 }, () => ({ kind: 'shape_failed', lane: 'ats_feed', ats: 'lever' })),
    );
    // Nothing in the event tells one board from another: the alarm cannot be per board.
    expect(Object.keys(events[0] ?? {}).sort()).toEqual(['ats', 'kind', 'lane']);
  });

  it('does not report any other failure as a shape change', () => {
    expect(report('lever', { status: 'failed', error: 'ConnectorError:http_500' })).toEqual([]);
    expect(report('lever', { status: 'unsupported' })).toEqual([]);
  });

  it('counts postings set aside and repaired, and stays quiet for a clean refresh', () => {
    expect(report('ashby', ok())).toEqual([]);
    expect(report('ashby', ok({ quarantined: 2, repaired: 1, repairs: { title_cut: 1 } }))).toEqual(
      [{ kind: 'postings', lane: 'ats_feed', ats: 'ashby', quarantined: 2, repaired: 1 }],
    );
  });
});

describe('T-822: the alarm list names every board connector', () => {
  it('has one vendor for each hiring system the crawl reads', () => {
    const systems = [
      'greenhouse',
      'lever',
      'ashby',
      'smartrecruiters',
      'recruitee',
      'workable',
      'teamtailor',
    ];
    const registry = boardConnectors();
    expect(systems.filter((ats) => registry.forAts(ats) !== undefined)).toEqual(systems);
    expect(registry.sources()).toHaveLength(systems.length);
    expect([...CRAWL_SHAPE_VENDORS]).toEqual(systems);
  });
});
