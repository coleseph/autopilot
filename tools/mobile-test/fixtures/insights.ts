/** Insights scenarios (T-908 section 8): the example screen's data, through the real contracts. */
import type { InsightView } from '@autopilot/contracts';
import { fail, defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

const MIN_SAMPLE = 5;

function card(s: ReturnType<typeof seeded>, rule: InsightView['ruleKey']): InsightView {
  return {
    id: s.id(),
    ruleKey: rule,
    status: 'new',
    narrative: 'Applications with a cover letter heard back more often.',
    action: { kind: 'attach_cover_letter' },
    better: { label: 'With a cover letter', n: 12, k: 5, mean: 0.42, lo: 0.2, hi: 0.66 },
    worse: { label: 'Without', n: 14, k: 2, mean: 0.14, lo: 0.04, hi: 0.31 },
    confidence: 0.91,
    createdAt: s.iso(60),
  };
}

const totals = { submitted: 31, resolved: 26, positive: 7, pending: 5 };

export const insightsBasic = defineScenario({
  name: 'insights.basic',
  state: () => {
    const s = seeded(1);
    return { items: [card(s, 'cover_letter'), card(s, 'apply_early')] };
  },
  handlers: {
    'insights.list': (_req, state) => ({ minSample: MIN_SAMPLE, totals, items: state.items }),
    'insights.dismiss': (req, state) => {
      const found = state.items.find((i) => i.id === req.params.insightId);
      if (!found) return fail('not_found');
      found.status = 'dismissed';
      return { id: found.id, status: found.status };
    },
  },
});

export const insightsEmpty = defineScenario({
  name: 'insights.empty',
  state: () => ({}),
  handlers: {
    'insights.list': {
      minSample: MIN_SAMPLE,
      totals: { submitted: 2, resolved: 1, positive: 0, pending: 1 },
      items: [],
    },
  },
});

export const insightsDismiss = defineScenario({
  name: 'insights.dismiss',
  state: () => ({ cards: [card(seeded(2), 'raise_fit_threshold')] }),
  handlers: {
    'insights.list': (_req, state) => ({
      minSample: MIN_SAMPLE,
      totals,
      items: state.cards.filter((c) => c.status === 'new'),
    }),
    'insights.dismiss': (req, state) => {
      const found = state.cards.find((c) => c.id === req.params.insightId);
      if (!found) return fail('not_found');
      found.status = 'dismissed';
      return { id: found.id, status: found.status };
    },
  },
});

/** The accept flow (T-929): confirming marks the card taken, and the reloaded list shows the badge. */
export const insightsAccept = defineScenario({
  name: 'insights.accept',
  state: () => ({ cards: [card(seeded(3), 'cover_letter')] }),
  handlers: {
    'insights.list': (_req, state) => ({ minSample: MIN_SAMPLE, totals, items: state.cards }),
    'insights.accept': (req, state) => {
      const found = state.cards.find((c) => c.id === req.params.insightId);
      if (!found) return fail('not_found');
      found.status = 'applied';
      return { id: found.id, status: found.status };
    },
  },
});

/** One open, one taken and one dismissed suggestion, for the badges. */
export const insightsHistory = defineScenario({
  name: 'insights.history',
  state: () => {
    const s = seeded(4);
    const open = card(s, 'cover_letter');
    const taken = { ...card(s, 'apply_early'), status: 'applied' as const };
    const dismissed = { ...card(s, 'raise_fit_threshold'), status: 'dismissed' as const };
    return { items: [open, taken, dismissed] };
  },
  handlers: {
    'insights.list': (_req, state) => ({ minSample: MIN_SAMPLE, totals, items: state.items }),
  },
});

/** The API is down: the screen shows its error state with a reference. */
export const insightsUnavailable = defineScenario({
  name: 'insights.unavailable',
  state: () => ({}),
  handlers: { 'insights.list': () => fail('unavailable') },
});

export const INSIGHT_SCENARIOS = [
  insightsBasic,
  insightsEmpty,
  insightsDismiss,
  insightsAccept,
  insightsHistory,
  insightsUnavailable,
] as const;
