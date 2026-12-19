import {
  APPLICATION_EVENTS,
  APPLICATION_STATES,
  INITIAL_STATES,
  LANES,
  OUTBOX_PAYLOADS,
  type ApplicationEvent,
  type ApplicationState,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { PRE_SUBMIT_STATES, TERMINAL_STATES, TRANSITIONS } from './table.js';
import { InvalidTransitionError, transition, type ApplicationRef } from './transition.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const USER = '0190a0b0-0000-7000-8000-000000000002';
const actor = `user:${USER}` as const;
const app = (
  state: ApplicationState,
  lane: ApplicationRef['lane'] = 'one_tap',
): ApplicationRef => ({
  id: APP,
  userId: USER,
  state,
  lane,
});
const inputFor = (event: ApplicationEvent) => ({
  event,
  actor,
  ...(event === 'raise_needs_you' || event === 'submit_interrupted' || event === 'demote_lane'
    ? { reason: 'missing_answer' as const }
    : {}),
  ...(event === 'resolve_needs_you' ? { resumeTo: 'drafted' as const } : {}),
  ...(event === 'undo_observed_submit' ? { undoTo: 'awaiting_review' as const } : {}),
});

describe('exhaustive transition table (AC 1)', () => {
  const cases = APPLICATION_STATES.flatMap((s) => APPLICATION_EVENTS.map((e) => [s, e] as const));

  it(`covers all ${String(cases.length)} state × event pairs`, () => {
    expect(cases).toHaveLength(APPLICATION_STATES.length * APPLICATION_EVENTS.length);
  });

  it.each(cases)('%s + %s: allowed exactly when the table lists it', (state, event) => {
    const allowed = TRANSITIONS[event].from.includes(state);
    if (allowed) {
      const result = transition(app(state), inputFor(event));
      expect(result.from).toBe(state);
      expect(APPLICATION_STATES).toContain(result.to);
    } else {
      expect(() => transition(app(state), inputFor(event))).toThrow(InvalidTransitionError);
      try {
        transition(app(state), inputFor(event));
      } catch (err) {
        expect((err as InvalidTransitionError).code).toBe('edge_not_allowed');
      }
    }
  });
});

describe('doc 04 section 4 edges', () => {
  const edge = (
    from: ApplicationState,
    event: ApplicationEvent,
    to: ApplicationState,
    lane?: ApplicationRef['lane'],
  ) => [from, event, to, lane ?? 'one_tap'] as const;
  it.each([
    edge('discovered', 'match', 'matched'),
    edge('matched', 'skip', 'skipped'),
    edge('matched', 'queue', 'queued'),
    edge('queued', 'start_draft', 'drafting'),
    edge('drafting', 'draft_ready', 'drafted'),
    edge('drafted', 'route_to_lane', 'awaiting_review', 'one_tap'),
    edge('drafted', 'route_to_lane', 'auto_ready', 'auto'),
    edge('drafted', 'route_to_lane', 'manual_prep', 'manual'),
    edge('awaiting_review', 'start_submit', 'submitting'),
    edge('auto_ready', 'start_submit', 'submitting'),
    edge('submitting', 'submit_succeeded', 'submitted'),
    edge('submitting', 'submit_failed_retryable', 'failed_retryable'),
    edge('failed_retryable', 'retry_submit', 'submitting'),
    edge('failed_retryable', 'give_up', 'failed_final'),
    edge('needs_you', 'withdraw', 'withdrawn'),
    edge('submitted', 'acknowledge', 'acknowledged'),
    edge('acknowledged', 'assessment_received', 'assessment'),
    edge('acknowledged', 'interview_requested', 'interview_requested'),
    edge('acknowledged', 'rejected', 'rejected'),
    edge('acknowledged', 'offer_received', 'offer'),
    edge('acknowledged', 'ghost_timeout', 'ghosted'),
    edge('interview_requested', 'interview_scheduled', 'interviewing'),
    edge('interviewing', 'offer_received', 'offer'),
    edge('interviewing', 'rejected', 'rejected'),
    edge('interviewing', 'withdraw', 'withdrawn'),
  ])('%s --%s--> %s (lane %s)', (from, event, to, lane) => {
    expect(transition(app(from, lane), inputFor(event)).to).toBe(to);
  });

  it.each(PRE_SUBMIT_STATES)('%s can raise needs_you and resume back to itself', (state) => {
    const raised = transition(app(state), {
      event: 'raise_needs_you',
      actor,
      reason: 'captcha_or_login_wall',
    });
    expect(raised.to).toBe('needs_you');
    const resumed = transition(app('needs_you'), {
      event: 'resolve_needs_you',
      actor,
      resumeTo: state,
    });
    expect(resumed.to).toBe(state);
  });
});

describe('guards', () => {
  it('route_to_lane needs a lane', () => {
    expect(() => transition(app('drafted', null), inputFor('route_to_lane'))).toThrow(
      /lane_required/,
    );
  });
  it.each([undefined, 'submitted', 'needs_you', 'offer'] as const)(
    'resume to %s is rejected',
    (resumeTo) => {
      expect(() =>
        transition(app('needs_you'), {
          event: 'resolve_needs_you',
          actor,
          ...(resumeTo ? { resumeTo } : {}),
        }),
      ).toThrow(/resume_state_invalid/);
    },
  );
  it('raise_needs_you needs a reason code', () => {
    expect(() => transition(app('drafted'), { event: 'raise_needs_you', actor })).toThrow(
      /reason_required/,
    );
  });
  it('submitting cannot be withdrawn mid-flight', () => {
    expect(() => transition(app('submitting'), inputFor('withdraw'))).toThrow(
      InvalidTransitionError,
    );
  });
});

describe('undo_observed_submit (T-408)', () => {
  it('returns a submitted application to the state it came from', () => {
    for (const undoTo of ['awaiting_review', 'manual_prep'] as const) {
      const r = transition(app('submitted'), { event: 'undo_observed_submit', actor, undoTo });
      expect(r.to).toBe(undoTo);
      expect(r.effects.some((e) => e.topic === 'workflow.ghost_timer')).toBe(false);
    }
  });

  it.each([
    ['no prior state', { actor }],
    ['a non-fill target', { actor, undoTo: 'drafted' as const }],
    ['a system actor', { actor: 'system' as const, undoTo: 'awaiting_review' as const }],
    [
      'a worker actor',
      { actor: 'worker:ghost_timer' as const, undoTo: 'awaiting_review' as const },
    ],
  ])('refuses %s', (_n, rest) => {
    try {
      transition(app('submitted'), { event: 'undo_observed_submit', ...rest });
      expect.unreachable();
    } catch (err) {
      expect((err as InvalidTransitionError).code).toBe('undo_not_allowed');
    }
  });
});

describe('submit_interrupted (T-409)', () => {
  it('moves submitting to needs_you with a notification and needs a reason', () => {
    const r = transition(app('submitting', 'auto'), {
      event: 'submit_interrupted',
      actor,
      reason: 'captcha_or_login_wall',
    });
    expect(r.to).toBe('needs_you');
    expect(r.effects.map((e) => e.topic)).toContain('notify.needs_you');
    expect(() =>
      transition(app('submitting', 'auto'), { event: 'submit_interrupted', actor }),
    ).toThrow(/reason_required/);
  });

  it('is allowed from submitting only', () => {
    for (const s of APPLICATION_STATES) {
      if (s === 'submitting') continue;
      expect(() =>
        transition(app(s, 'auto'), { event: 'submit_interrupted', actor, reason: 'ats_error' }),
      ).toThrow();
    }
  });

  it('cannot resume into submitting', () => {
    expect(() =>
      transition(app('needs_you', 'auto'), {
        event: 'resolve_needs_you',
        actor,
        resumeTo: 'submitting',
      }),
    ).toThrow(/resume_state_invalid/);
  });
});

describe('demote_lane (T-409)', () => {
  it('moves auto_ready to awaiting_review, needs a reason and starts nothing', () => {
    const r = transition(app('auto_ready', 'auto'), {
      event: 'demote_lane',
      actor,
      reason: 'captcha_or_login_wall',
    });
    expect(r.to).toBe('awaiting_review');
    expect(r.effects).toEqual([]);
    expect(() => transition(app('auto_ready', 'auto'), { event: 'demote_lane', actor })).toThrow(
      /reason_required/,
    );
  });

  it('is allowed from auto_ready only', () => {
    for (const s of APPLICATION_STATES) {
      if (s === 'auto_ready') continue;
      expect(() =>
        transition(app(s, 'auto'), { event: 'demote_lane', actor, reason: 'lane_policy' }),
      ).toThrow();
    }
  });
});

describe('graph properties', () => {
  const outgoing = (s: ApplicationState) =>
    APPLICATION_EVENTS.filter((e) => TRANSITIONS[e].from.includes(s));

  it.each(TERMINAL_STATES)('%s is terminal (no outgoing edge)', (s) => {
    expect(outgoing(s)).toEqual([]);
  });

  it.each(APPLICATION_STATES.filter((s) => !(TERMINAL_STATES as readonly string[]).includes(s)))(
    '%s has an outgoing edge',
    (s) => {
      expect(outgoing(s).length).toBeGreaterThan(0);
    },
  );

  it('every state is reachable from an initial state', () => {
    const seen = new Set<ApplicationState>(INITIAL_STATES);
    const frontier: ApplicationState[] = [...INITIAL_STATES];
    while (frontier.length > 0) {
      const s = frontier.pop() as ApplicationState;
      for (const e of outgoing(s)) {
        for (const lane of LANES) {
          const to = transition(app(s, lane), inputFor(e)).to;
          if (!seen.has(to)) {
            seen.add(to);
            frontier.push(to);
          }
        }
      }
    }
    expect([...seen].sort()).toEqual([...APPLICATION_STATES].sort());
  });
});

describe('side effects', () => {
  it('every effect payload validates against its outbox schema', () => {
    for (const s of APPLICATION_STATES) {
      for (const e of APPLICATION_EVENTS) {
        if (!TRANSITIONS[e].from.includes(s)) continue;
        for (const lane of LANES) {
          for (const fx of transition(app(s, lane), inputFor(e)).effects) {
            expect(() => OUTBOX_PAYLOADS[fx.topic].parse(fx.payload)).not.toThrow();
          }
        }
      }
    }
  });

  it('queued starts drafting; auto_ready starts submit; submitted arms the ghost timer', () => {
    expect(transition(app('matched'), inputFor('queue')).effects.map((f) => f.topic)).toEqual([
      'workflow.draft',
    ]);
    expect(
      transition(app('drafted', 'auto'), inputFor('route_to_lane')).effects.map((f) => f.topic),
    ).toEqual(['workflow.submit']);
    expect(
      transition(app('submitting'), inputFor('submit_succeeded')).effects.map((f) => f.topic),
    ).toEqual(['workflow.ghost_timer', 'notify.status_change']);
  });

  it('entering awaiting_review or manual_prep from drafted prepares answers (T-408)', () => {
    const topics = (s: ApplicationState, lane: ApplicationRef['lane'], e: ApplicationEvent) =>
      transition(app(s, lane), inputFor(e)).effects.map((f) => f.topic);
    expect(topics('drafted', 'one_tap', 'route_to_lane')).toContain('workflow.prepare_answers');
    expect(topics('drafted', 'manual', 'route_to_lane')).toContain('workflow.prepare_answers');
    expect(topics('drafted', 'auto', 'route_to_lane')).not.toContain('workflow.prepare_answers');
    // A resume after needs-you keeps the answers the user just gave.
    const resumed = transition(app('needs_you'), {
      event: 'resolve_needs_you',
      actor,
      resumeTo: 'awaiting_review',
    });
    expect(resumed.to).toBe('awaiting_review');
    expect(resumed.effects.map((f) => f.topic)).not.toContain('workflow.prepare_answers');
  });
});
