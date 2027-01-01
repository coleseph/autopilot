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
import {
  DRAFT_START,
  EMAIL_OUTCOME_ACTOR,
  InvalidTransitionError,
  startsDraft,
  transition,
  type ApplicationRef,
  type TransitionInput,
} from './transition.js';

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
/** T-956: a system skip from drafted or auto_ready, and every deferral, come from a system actor. */
const systemMove = (event: ApplicationEvent, state?: ApplicationState): boolean =>
  event === 'defer_send' || (event === 'skip' && (state === 'drafted' || state === 'auto_ready'));
/** T-1021: from auto_ready and needs_you only the person's own report marks it sent. */
function selfSentReason(
  event: ApplicationEvent,
  state?: ApplicationState,
): Partial<TransitionInput> {
  const only = state === 'auto_ready' || state === 'needs_you';
  return event === 'mark_submitted_manually' && only ? { reason: 'user_reported' } : {};
}
/** The reason each event needs in these tests (T-956 system skips use a system reason). */
function reasonFor(event: ApplicationEvent, state?: ApplicationState): Partial<TransitionInput> {
  if (event === 'raise_needs_you' || event === 'submit_interrupted' || event === 'demote_lane')
    return { reason: 'missing_answer' };
  if (event === 'skip') return { reason: systemMove(event, state) ? 'weak_match' : 'skip_other' };
  if (event === 'revise') return { reason: 'draft_edited' };
  if (event === 'defer_send') return { reason: 'daily_limit' };
  return selfSentReason(event, state);
}
const TARGETS: Partial<Record<ApplicationEvent, Partial<TransitionInput>>> = {
  resolve_needs_you: { resumeTo: 'drafted' },
  undo_observed_submit: { undoTo: 'awaiting_review' },
  undo_email_outcome: { revertTo: 'submitted' },
  undo_system_skip: { systemSkipReason: 'weak_match' },
};
const inputFor = (event: ApplicationEvent, state?: ApplicationState): TransitionInput => ({
  event,
  actor: systemMove(event, state) ? 'worker:placer' : actor,
  ...reasonFor(event, state),
  ...TARGETS[event],
});

describe('exhaustive transition table (AC 1)', () => {
  const cases = APPLICATION_STATES.flatMap((s) => APPLICATION_EVENTS.map((e) => [s, e] as const));

  it(`covers all ${String(cases.length)} state × event pairs`, () => {
    expect(cases).toHaveLength(APPLICATION_STATES.length * APPLICATION_EVENTS.length);
  });

  it.each(cases)('%s + %s: allowed exactly when the table lists it', (state, event) => {
    const allowed = TRANSITIONS[event].from.includes(state);
    if (allowed) {
      const result = transition(app(state), inputFor(event, state));
      expect(result.from).toBe(state);
      expect(APPLICATION_STATES).toContain(result.to);
    } else {
      expect(() => transition(app(state), inputFor(event, state))).toThrow(InvalidTransitionError);
      try {
        transition(app(state), inputFor(event, state));
      } catch (err) {
        expect((err as InvalidTransitionError).code).toBe('edge_not_allowed');
      }
    }
  });
});

describe('which transitions write workflow.draft (T-810)', () => {
  // Every allowed (state, event, lane), and every resume/undo/revert target, through transition().
  const seen = new Map<string, boolean>();
  for (const state of APPLICATION_STATES)
    for (const event of APPLICATION_EVENTS)
      for (const lane of LANES)
        for (const target of APPLICATION_STATES) {
          const input: TransitionInput = {
            ...inputFor(event),
            ...(event === 'resolve_needs_you' ? { resumeTo: target } : {}),
            ...(event === 'undo_observed_submit' ? { undoTo: target } : {}),
            ...(event === 'undo_email_outcome' ? { revertTo: target } : {}),
          };
          let result;
          try {
            result = transition(app(state, lane), input);
          } catch {
            continue;
          }
          const writes = result.effects.some((e) => e.topic === 'workflow.draft');
          const key = `${event}->${result.to}`;
          expect(seen.get(key) ?? writes, key).toBe(writes);
          seen.set(key, writes);
        }

  it('an (event, to) pair writes workflow.draft exactly when DRAFT_START says so', () => {
    expect(seen.size).toBeGreaterThan(40);
    for (const [key, writes] of seen) {
      const [event, to] = key.split('->') as [ApplicationEvent, ApplicationState];
      expect(startsDraft(event, to), key).toBe(writes);
    }
  });

  it('every DRAFT_START rule is reachable, so the db query matches no stale path', () => {
    const writing = [...seen].filter(([, w]) => w).map(([k]) => k);
    for (const to of DRAFT_START.anyEventTo)
      expect(
        writing.some((k) => k.endsWith(`->${to}`)),
        to,
      ).toBe(true);
    for (const { event, to } of DRAFT_START.eventTo) expect(writing).toContain(`${event}->${to}`);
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
    edge('awaiting_review', 'approve', 'approved'),
    edge('approved', 'revise', 'awaiting_review'),
    edge('approved', 'start_submit', 'submitting'),
    edge('approved', 'mark_submitted_manually', 'submitted'),
    edge('awaiting_review', 'skip', 'skipped'),
    edge('approved', 'skip', 'skipped'),
    edge('manual_prep', 'skip', 'skipped'),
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
    expect(transition(app(from, lane), inputFor(event, from)).to).toBe(to);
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
    // T-708: needs-you changed the answers, so an approval is not resumed.
    expect(resumed.to).toBe(state === 'approved' ? 'awaiting_review' : state);
  });
});

describe('review actions (T-708)', () => {
  const codeOf = (fn: () => unknown): string | undefined => {
    try {
      fn();
      return undefined;
    } catch (err) {
      return (err as InvalidTransitionError).code;
    }
  };

  it('approve emits application.approved with ids only', () => {
    const r = transition(app('awaiting_review'), { event: 'approve', actor });
    expect(r.to).toBe('approved');
    expect(r.effects).toEqual([
      { topic: 'application.approved', payload: { applicationId: APP, userId: USER } },
    ]);
  });

  it.each(['system', 'worker:draft', 'agent:outreach'] as const)(
    'only the user approves (%s refused)',
    (other) => {
      expect(
        codeOf(() => transition(app('awaiting_review'), { event: 'approve', actor: other })),
      ).toBe('actor_not_allowed');
    },
  );

  it('approve takes no reason', () => {
    expect(
      codeOf(() =>
        transition(app('awaiting_review'), { event: 'approve', actor, reason: 'user_action' }),
      ),
    ).toBe('reason_not_allowed');
  });

  it('nothing submits unapproved One-tap work', () => {
    expect(codeOf(() => transition(app('awaiting_review'), inputFor('start_submit')))).toBe(
      'edge_not_allowed',
    );
  });

  it('revise comes from the user or a worker, with what changed', () => {
    for (const a of [actor, 'worker:answer_prep'] as const) {
      const r = transition(app('approved'), {
        event: 'revise',
        actor: a,
        reason: 'answers_changed',
      });
      expect(r.to).toBe('awaiting_review');
      expect(r.effects).toEqual([]);
    }
    expect(
      codeOf(() =>
        transition(app('approved'), { event: 'revise', actor: 'system', reason: 'draft_edited' }),
      ),
    ).toBe('actor_not_allowed');
    expect(
      codeOf(() =>
        transition(app('approved'), {
          event: 'revise',
          actor: 'agent:outreach',
          reason: 'draft_edited',
        }),
      ),
    ).toBe('actor_not_allowed');
    expect(codeOf(() => transition(app('approved'), { event: 'revise', actor }))).toBe(
      'reason_required',
    );
    expect(
      codeOf(() => transition(app('approved'), { event: 'revise', actor, reason: 'skip_other' })),
    ).toBe('reason_not_allowed');
  });

  it.each(['awaiting_review', 'approved', 'manual_prep'] as const)(
    'a user skip from %s needs a skip reason',
    (state) => {
      expect(codeOf(() => transition(app(state), { event: 'skip', actor }))).toBe(
        'reason_required',
      );
      expect(
        codeOf(() => transition(app(state), { event: 'skip', actor, reason: 'user_action' })),
      ).toBe('reason_required');
      expect(transition(app(state), { event: 'skip', actor, reason: 'skip_location' }).reason).toBe(
        'skip_location',
      );
    },
  );

  it('skip reasons belong to user skips; revise reasons to revise', () => {
    expect(
      codeOf(() =>
        transition(app('matched'), { event: 'skip', actor: 'system', reason: 'skip_other' }),
      ),
    ).toBe('actor_not_allowed');
    expect(
      codeOf(() =>
        transition(app('drafted'), {
          event: 'raise_needs_you',
          actor,
          reason: 'skip_company',
        }),
      ),
    ).toBe('reason_not_allowed');
    expect(
      codeOf(() =>
        transition(app('drafted'), {
          event: 'raise_needs_you',
          actor,
          reason: 'answers_changed',
        }),
      ),
    ).toBe('reason_not_allowed');
    // A skip from discovery needs no reason (the user never saw a draft).
    expect(transition(app('matched'), { event: 'skip', actor }).to).toBe('skipped');
  });

  it('an undo never lands back in approved', () => {
    const r = transition(app('submitted'), {
      event: 'undo_observed_submit',
      actor,
      undoTo: 'approved',
    });
    expect(r.to).toBe('awaiting_review');
  });

  it('only approve enters approved', () => {
    const into = APPLICATION_STATES.flatMap((s) =>
      APPLICATION_EVENTS.filter(
        (e) => TRANSITIONS[e].from.includes(s) && TRANSITIONS[e].to === 'approved',
      ),
    );
    expect([...new Set(into)]).toEqual(['approve']);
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

describe('email outcomes (T-728, docs/design/T-728-email-outcomes.md)', () => {
  const EMAIL_EVENT = '0190a0b0-0000-7000-8000-0000000000e1';
  const email = {
    actor: EMAIL_OUTCOME_ACTOR,
    reason: 'email_signal',
    emailEventId: EMAIL_EVENT,
  } as const;
  const codeOf = (f: () => unknown): string | undefined => {
    try {
      f();
    } catch (err) {
      return (err as InvalidTransitionError).code;
    }
    return undefined;
  };

  it('moves a submitted application on each of the four email events', () => {
    expect(transition(app('submitted'), { event: 'acknowledge', ...email }).to).toBe(
      'acknowledged',
    );
    expect(transition(app('submitted'), { event: 'assessment_received', ...email }).to).toBe(
      'assessment',
    );
    expect(transition(app('submitted'), { event: 'interview_requested', ...email }).to).toBe(
      'interview_requested',
    );
    expect(transition(app('submitted'), { event: 'rejected', ...email }).to).toBe('rejected');
  });

  it('lets the email actor fire only its four events, and only as email_signal', () => {
    expect(codeOf(() => transition(app('submitted'), { event: 'withdraw', ...email }))).toBe(
      'actor_not_allowed',
    );
    expect(
      codeOf(() => transition(app('submitted'), { event: 'rejected', actor: EMAIL_OUTCOME_ACTOR })),
    ).toBe('reason_required');
    // The email behind the move is required for the email actor, and refused for anyone else.
    expect(
      codeOf(() =>
        transition(app('submitted'), {
          event: 'rejected',
          actor: EMAIL_OUTCOME_ACTOR,
          reason: 'email_signal',
        }),
      ),
    ).toBe('reason_required');
    expect(
      codeOf(() =>
        transition(app('submitted'), {
          event: 'withdraw',
          actor: `user:${USER}`,
          emailEventId: EMAIL_EVENT,
        }),
      ),
    ).toBe('actor_not_allowed');
  });

  it('announces every email move with its email, never silently (condition 2)', () => {
    for (const [from, event] of [
      ['submitted', 'acknowledge'],
      ['submitted', 'assessment_received'],
      ['acknowledged', 'interview_requested'],
      ['submitted', 'rejected'],
    ] as const) {
      const notices = transition(app(from), { event, ...email }).effects.filter(
        (f) => f.topic === 'notify.status_change',
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]?.payload).toMatchObject({ emailEventId: EMAIL_EVENT });
    }
  });

  it('ghosted: a late auto_ack does nothing, a late interview or rejection moves it (condition 4)', () => {
    expect(codeOf(() => transition(app('ghosted'), { event: 'acknowledge', ...email }))).toBe(
      'edge_not_allowed',
    );
    expect(
      codeOf(() => transition(app('ghosted'), { event: 'assessment_received', ...email })),
    ).toBe('edge_not_allowed');
    expect(transition(app('ghosted'), { event: 'interview_requested', ...email }).to).toBe(
      'interview_requested',
    );
    expect(transition(app('ghosted'), { event: 'rejected', ...email }).to).toBe('rejected');
  });

  it('never moves backwards: an auto_ack after an assessment is not an edge', () => {
    expect(codeOf(() => transition(app('assessment'), { event: 'acknowledge', ...email }))).toBe(
      'edge_not_allowed',
    );
  });

  it('undo_email_outcome returns to the state the email moved from, for the user only', () => {
    for (const [from, revertTo] of [
      ['rejected', 'interviewing'],
      ['rejected', 'ghosted'],
      ['acknowledged', 'submitted'],
      ['interview_requested', 'assessment'],
    ] as const) {
      const r = transition(app(from), { event: 'undo_email_outcome', actor, revertTo });
      expect(r.to).toBe(revertTo);
    }
    const refused: Pick<TransitionInput, 'actor' | 'revertTo'>[] = [
      { actor },
      { actor, revertTo: 'approved' as const },
      { actor: EMAIL_OUTCOME_ACTOR, revertTo: 'submitted' as const },
      { actor: 'worker:ghost_timer' as const, revertTo: 'submitted' as const },
    ];
    for (const rest of refused)
      expect(
        codeOf(() => transition(app('rejected'), { event: 'undo_email_outcome', ...rest })),
      ).toBe('revert_not_allowed');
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

  it.each(TERMINAL_STATES)('%s is terminal (no outgoing edge but the two user undos)', (s) => {
    const undo: Partial<Record<ApplicationState, readonly string[]>> = {
      rejected: ['undo_email_outcome'],
      skipped: ['undo_system_skip'],
    };
    expect(outgoing(s)).toEqual(undo[s] ?? []);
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
          const to = transition(app(s, lane), inputFor(e, s)).to;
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
          for (const fx of transition(app(s, lane), inputFor(e, s)).effects) {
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

  it('T-956 part 4: routing from drafted starts no preparation (the draft step prepares first)', () => {
    const topics = (s: ApplicationState, lane: ApplicationRef['lane'], e: ApplicationEvent) =>
      transition(app(s, lane), inputFor(e, s)).effects.map((f) => f.topic);
    for (const lane of ['one_tap', 'manual', 'auto'] as const)
      expect(topics('drafted', lane, 'route_to_lane')).not.toContain('workflow.prepare_answers');
    // A resume after needs-you keeps the answers the user just gave.
    const resumed = transition(app('needs_you'), {
      event: 'resolve_needs_you',
      actor,
      resumeTo: 'awaiting_review',
    });
    expect(resumed.to).toBe('awaiting_review');
    expect(resumed.effects.map((f) => f.topic)).not.toContain('workflow.prepare_answers');
  });

  it('a resume into drafting starts a new draft run; other resumes do not (T-704)', () => {
    const topicsOf = (resumeTo: ApplicationState) =>
      transition(app('needs_you'), { event: 'resolve_needs_you', actor, resumeTo }).effects.map(
        (f) => f.topic,
      );
    expect(topicsOf('drafting')).toEqual(['workflow.draft']);
    expect(topicsOf('drafted')).not.toContain('workflow.draft');
    expect(topicsOf('awaiting_review')).not.toContain('workflow.draft');
  });
});

describe('I sent it myself (T-1021)', () => {
  const mark = (from: ApplicationState, input: Partial<TransitionInput> = {}) =>
    transition(app(from), {
      event: 'mark_submitted_manually',
      actor,
      reason: 'user_reported',
      ...input,
    });

  it.each(['awaiting_review', 'approved', 'manual_prep', 'auto_ready', 'needs_you'] as const)(
    'T-1021 AC 2: a person marks %s as sent',
    (from) => {
      expect(mark(from).to).toBe('submitted');
    },
  );

  it('T-1021 AC 4: never from submitting, where the click may have happened', () => {
    expect(() => mark('submitting')).toThrow(InvalidTransitionError);
  });

  it('from auto_ready and needs_you only the reason user_reported is accepted', () => {
    for (const from of ['auto_ready', 'needs_you'] as const) {
      expect(() => mark(from, { reason: 'extension_observed' })).toThrow(InvalidTransitionError);
      expect(() => transition(app(from), { event: 'mark_submitted_manually', actor })).toThrow(
        InvalidTransitionError,
      );
    }
  });

  it('only a person reports, and the reason belongs to this event alone', () => {
    expect(() => mark('auto_ready', { actor: 'worker:placer' })).toThrow(InvalidTransitionError);
    expect(() => mark('needs_you', { actor: 'agent:outreach' as never })).toThrow(
      InvalidTransitionError,
    );
    expect(() =>
      transition(app('awaiting_review'), { event: 'withdraw', actor, reason: 'user_reported' }),
    ).toThrow(InvalidTransitionError);
  });

  it('T-1021 AC 6: undo never returns to a state that something sends from without a press', () => {
    // Every state a claim (start_submit, retry_submit) starts from: a worker or the extension sends there.
    const claimed = new Set<ApplicationState>([
      ...TRANSITIONS.start_submit.from,
      ...TRANSITIONS.retry_submit.from,
    ]);
    for (const from of TRANSITIONS.mark_submitted_manually.from) {
      const r = transition(app('submitted'), {
        event: 'undo_observed_submit',
        actor,
        undoTo: from,
      });
      expect(claimed.has(r.to), `${from} -> ${r.to}`).toBe(false);
      expect(r.effects.some((e) => e.topic === 'workflow.submit')).toBe(false);
    }
    // A mark from needs_you returns to needs_you, never through resume.
    expect(
      transition(app('submitted'), { event: 'undo_observed_submit', actor, undoTo: 'needs_you' })
        .to,
    ).toBe('needs_you');
    expect(
      transition(app('submitted'), { event: 'undo_observed_submit', actor, undoTo: 'auto_ready' })
        .to,
    ).toBe('awaiting_review');
  });
});
