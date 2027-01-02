/**
 * Today scenarios (T-916): the three reads the screen makes (needs-you, applications, insights) and
 * the answer write, through the real contracts. Ids and times come from the seeded counter.
 */
import type { ApplicationListItem, NeedsYouItem } from '@autopilot/contracts';
import { fail, defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

type Seed = ReturnType<typeof seeded>;

function item(s: Seed, over: Partial<NeedsYouItem> = {}): NeedsYouItem {
  return {
    id: s.id(),
    applicationId: s.id(),
    kind: 'field',
    reason: 'unknown_question',
    questionText: 'Why do you want to work here?',
    options: [],
    intentKey: null,
    suggestion: {
      text: 'I like building payment systems that work the same way every day.',
      facts: [{ id: s.id(), text: 'Built the ledger service at Example Payments' }],
    },
    job: { title: 'Backend Engineer', company: 'Example Payments' },
    canSave: true,
    sensitive: false,
    createdAt: s.iso(120),
    ...over,
  };
}

function app(
  s: Seed,
  n: number,
  state: ApplicationListItem['state'],
  ago: number,
): ApplicationListItem {
  return {
    id: s.id(),
    title: `Platform Engineer ${String(n)}`,
    company: 'Acme',
    profile: 'Backend',
    state,
    lane: 'one_tap',
    updatedAt: s.iso(ago),
    strength: 80,
    ready: false,
    sentReported: false,
  };
}

const NO_INSIGHTS = {
  minSample: 5,
  totals: { submitted: 12, resolved: 6, positive: 2, pending: 6 },
  items: [],
};

export const todayBasic = defineScenario({
  name: 'today.basic',
  state: () => {
    const s = seeded(3);
    return {
      needs: [
        item(s),
        item(s, {
          questionText: 'Are you legally authorised to work here?',
          options: ['Yes', 'No'],
        }),
      ],
      apps: [
        app(s, 1, 'awaiting_review', 30),
        app(s, 2, 'approved', 90),
        app(s, 3, 'interview_requested', 60 * 48),
        app(s, 4, 'submitted', 60 * 24 * 9),
      ],
    };
  },
  handlers: {
    'needsYou.list': (_req, state) => ({ items: state.needs, nextCursor: null }),
    'applications.list': (_req, state) => ({
      items: state.apps,
      nextCursor: null,
      total: state.apps.length,
    }),
    'insights.list': NO_INSIGHTS,
  },
});

export const todayEmpty = defineScenario({
  name: 'today.empty',
  state: () => ({}),
  handlers: {
    'needsYou.list': { items: [], nextCursor: null },
    'applications.list': { items: [], nextCursor: null, total: 0 },
    'insights.list': NO_INSIGHTS,
  },
});

/** One free-text item: the flow answers it and the fake API records exactly one resolve call. */
export const todayAnswer = defineScenario({
  name: 'today.answer',
  state: () => ({ needs: [item(seeded(4))], apps: [] as ApplicationListItem[] }),
  handlers: {
    'needsYou.list': (_req, state) => ({ items: state.needs, nextCursor: null }),
    'applications.list': (_req, state) => ({
      items: state.apps,
      nextCursor: null,
      total: state.apps.length,
    }),
    'insights.list': NO_INSIGHTS,
    'needsYou.resolve': (req, state) => {
      const found = state.needs.find((n) => n.id === req.params.itemId);
      if (!found) return fail('not_found');
      state.needs = state.needs.filter((n) => n.id !== found.id);
      return {
        itemId: found.id,
        applicationId: found.applicationId,
        resolution: req.body.save === true ? 'answered_saved' : 'answered_once',
        outcome: 'resumed',
      };
    },
  },
});

export const TODAY_SCENARIOS = [todayBasic, todayEmpty, todayAnswer] as const;
