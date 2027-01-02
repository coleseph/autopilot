import type { DataAccess } from '@autopilot/db';
import { describe, expect, it as vitestIt, vi } from 'vitest';
import { originIt } from '@autopilot/observability/testing';

import { OFFER_SWEEP_BATCH, runEventOfferSweep } from './offer-sweep.js';

const it = originIt(vitestIt);
const sweep = vi.hoisted(() => ({ sweepEventOffers: vi.fn() }));
vi.mock('@autopilot/db', () => sweep);

const scopes: string[] = [];
const data = {
  withSystemTx: (req: { scope: string }, fn: (tx: unknown) => Promise<number>) => {
    scopes.push(req.scope);
    return fn({});
  },
} as unknown as DataAccess;

describe('the sweep of overdue event offers (T-837)', () => {
  it('runs in the event_sweep scope and stops when a batch comes back short', async () => {
    sweep.sweepEventOffers.mockResolvedValueOnce(OFFER_SWEEP_BATCH).mockResolvedValueOnce(3);
    expect(await runEventOfferSweep({ data })).toEqual({
      moved: OFFER_SWEEP_BATCH + 3,
      more: false,
    });
    expect(scopes).toEqual(['event_sweep', 'event_sweep']);
    expect(sweep.sweepEventOffers).toHaveBeenLastCalledWith({}, OFFER_SWEEP_BATCH);
  });

  it('reports more when the batch cap stops it', async () => {
    sweep.sweepEventOffers.mockResolvedValue(5);
    expect(await runEventOfferSweep({ data, batch: 5, maxBatches: 2 })).toEqual({
      moved: 10,
      more: true,
    });
  });
});
