/**
 * T-718 §5: the worker metrics alarms read publish exactly the dimension sets EMF_DIMENSION_SETS
 * lists (an alarm reads one set; it cannot sum dimensions).
 */
import { EMF_DIMENSION_SETS } from '@autopilot/observability/alert-rules';
import { metricDimensionSets } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import '../files/metrics.js';
import '../runtime/metrics.js';
import './snapshot.js';

describe('worker EMF dimension sets for alarms (T-718)', () => {
  it.each([
    'workflow.runs',
    'outbox.oldest_pending_seconds',
    'send_route.held_hours',
    'discovery.boards_fresh_ratio',
    'review.backlog_oldest_seconds',
    'processing.oldest_waiting_seconds',
    'files.scans',
    'scanner.signature_age_seconds',
  ])('%s publishes its listed sets', (name) => {
    expect(metricDimensionSets(name)).toEqual(EMF_DIMENSION_SETS[name]);
  });
});
