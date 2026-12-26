/**
 * T-956 part 2: the state machine's system moves. The system skips a drafted or Auto application for
 * a system reason (a weak match never becomes a click), defers it when today's limit is reached, and
 * the person can take back a system skip into their own One-tap review (build condition 3).
 */
import {
  OUTBOX_PAYLOADS,
  SKIP_REASONS,
  SYSTEM_SKIP_REASONS,
  TRANSITION_REASONS,
  UNDOABLE_SYSTEM_SKIP_REASONS,
  type Actor,
  type ApplicationState,
  type Lane,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { SYSTEM_SKIP_STATES } from './table.js';
import {
  EMAIL_OUTCOME_ACTOR,
  InvalidTransitionError,
  isSystemActor,
  transition,
  type TransitionInput,
} from './transition.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const USER = '0190a0b0-0000-7000-8000-000000000002';
const user: Actor = `user:${USER}`;
const SYSTEM_ACTORS: readonly Actor[] = ['system', 'worker:placer', 'worker:drafts'];
const NOT_SYSTEM: readonly Actor[] = [user, 'agent:outreach'];

const NEW_SYSTEM_REASONS = SYSTEM_SKIP_REASONS.filter((r) => r !== 'job_closed');
const run = (state: ApplicationState, input: TransitionInput, lane: Lane | null = 'auto') =>
  transition({ id: APP, userId: USER, state, lane }, input);
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof InvalidTransitionError) return err.code;
    throw err;
  }
  return 'allowed';
};

describe('T-956 AC 2: the system skips a drafted or Auto application, never with a click', () => {
  it.each(
    SYSTEM_SKIP_STATES.flatMap((s) =>
      SYSTEM_ACTORS.flatMap((a) => SYSTEM_SKIP_REASONS.map((r) => [s, a, r] as const)),
    ),
  )('%s, %s, %s: skipped, with no submit and no click', (state, actor, reason) => {
    const r = run(state, { event: 'skip', actor, reason });
    expect(r.to).toBe('skipped');
    expect(r.reason).toBe(reason);
    expect(r.effects).toEqual([]);
  });

  it.each(SYSTEM_SKIP_STATES.flatMap((s) => NOT_SYSTEM.map((a) => [s, a] as const)))(
    '%s: %s may not make a system skip',
    (state, actor) => {
      expect(codeOf(() => run(state, { event: 'skip', actor, reason: 'weak_match' }))).toBe(
        'actor_not_allowed',
      );
    },
  );

  it.each(
    SYSTEM_SKIP_STATES.flatMap((s) =>
      (['none', ...TRANSITION_REASONS] as const)
        .filter((r) => !(SYSTEM_SKIP_REASONS as readonly string[]).includes(r))
        .map((r) => [s, r] as const),
    ),
  )('%s: a skip for %s is refused (only system skip reasons)', (state, reason) => {
    const input: TransitionInput = {
      event: 'skip',
      actor: 'system',
      ...(reason === 'none' ? {} : { reason }),
    };
    expect(codeOf(() => run(state, input))).toBe('reason_required');
  });

  it.each(
    (['awaiting_review', 'approved', 'manual_prep'] as const).flatMap((s) =>
      NEW_SYSTEM_REASONS.map((r) => [s, r] as const),
    ),
  )('%s: a review the person holds is never skipped for %s', (state, reason) => {
    for (const actor of [user, 'system'] as const)
      expect(codeOf(() => run(state, { event: 'skip', actor, reason }))).toBe('reason_not_allowed');
  });

  it('the new reasons are refused on every other event', () => {
    for (const reason of [
      'weak_match',
      'company_excluded',
      'duplicate_applied',
      'scam_flag',
    ] as const)
      expect(
        codeOf(() => run('drafted', { event: 'route_to_lane', actor: 'system', reason })),
      ).toBe('reason_not_allowed');
  });

  it('job_closed keeps its T-706 use, and a user skip from review is unchanged', () => {
    expect(run('matched', { event: 'skip', actor: 'system', reason: 'job_closed' }).to).toBe(
      'skipped',
    );
    for (const reason of SKIP_REASONS)
      expect(run('awaiting_review', { event: 'skip', actor: user, reason }).to).toBe('skipped');
  });

  it('the email-outcome worker may not make a system move', () => {
    expect(
      codeOf(() =>
        run('drafted', { event: 'skip', actor: EMAIL_OUTCOME_ACTOR, reason: 'weak_match' }),
      ),
    ).toBe('actor_not_allowed');
    expect(
      codeOf(() =>
        run('auto_ready', {
          event: 'defer_send',
          actor: EMAIL_OUTCOME_ACTOR,
          reason: 'daily_limit',
        }),
      ),
    ).toBe('actor_not_allowed');
  });

  it('system actors are the system and workers only', () => {
    for (const a of SYSTEM_ACTORS) expect(isSystemActor(a)).toBe(true);
    for (const a of NOT_SYSTEM) expect(isSystemActor(a)).toBe(false);
    expect(isSystemActor('workers:x' as Actor)).toBe(false);
    expect(isSystemActor('systemx' as Actor)).toBe(false);
  });
});

describe('T-956 part 2: defer_send waits for a later day', () => {
  it.each(SYSTEM_SKIP_STATES.flatMap((s) => SYSTEM_ACTORS.map((a) => [s, a] as const)))(
    '%s by %s: the state stays and nothing is sent',
    (state, actor) => {
      const r = run(state, { event: 'defer_send', actor, reason: 'daily_limit' });
      expect(r.from).toBe(state);
      expect(r.to).toBe(state);
      expect(r.reason).toBe('daily_limit');
      expect(r.effects).toEqual([]);
    },
  );

  it('only a system actor defers, and only for daily_limit', () => {
    for (const actor of NOT_SYSTEM)
      expect(
        codeOf(() => run('auto_ready', { event: 'defer_send', actor, reason: 'daily_limit' })),
      ).toBe('actor_not_allowed');
    for (const r of ['none', ...TRANSITION_REASONS.filter((x) => x !== 'daily_limit')] as const) {
      const input: TransitionInput = {
        event: 'defer_send',
        actor: 'system',
        ...(r === 'none' ? {} : { reason: r }),
      };
      // A reason owned by skip or revise is refused first; every other reason is a missing daily_limit.
      const skipOnly: readonly string[] = [
        ...SKIP_REASONS,
        ...NEW_SYSTEM_REASONS,
        'draft_edited',
        'answers_changed',
      ];
      const want = skipOnly.includes(r) ? 'reason_not_allowed' : 'reason_required';
      expect(codeOf(() => run('auto_ready', input))).toBe(want);
    }
  });

  it('daily_limit belongs to defer_send alone', () => {
    expect(
      codeOf(() =>
        run('drafted', { event: 'route_to_lane', actor: 'system', reason: 'daily_limit' }),
      ),
    ).toBe('reason_not_allowed');
    expect(
      codeOf(() => run('drafted', { event: 'skip', actor: 'system', reason: 'daily_limit' })),
    ).toBe('reason_required');
  });

  it('entering auto_ready still starts the submit; a deferral does not', () => {
    const routed = run('drafted', { event: 'route_to_lane', actor: 'worker:drafts' });
    expect(routed.effects.map((e) => e.topic)).toEqual(['workflow.submit']);
  });
});

describe('T-956 build condition 3: the person takes back a system skip', () => {
  it.each(UNDOABLE_SYSTEM_SKIP_REASONS)(
    'a %s skip goes back to One-tap review, with its answers prepared',
    (reason) => {
      for (const lane of ['auto', 'one_tap', null] as const) {
        const r = run(
          'skipped',
          { event: 'undo_system_skip', actor: user, systemSkipReason: reason },
          lane,
        );
        expect(r.to).toBe('awaiting_review');
        expect(r.reason).toBeNull();
        expect(r.effects.map((e) => e.topic)).toEqual(['workflow.prepare_answers']);
        for (const e of r.effects)
          expect(() => OUTBOX_PAYLOADS[e.topic].parse(e.payload)).not.toThrow();
      }
    },
  );

  it('a closed job, a user skip or no system skip cannot be taken back', () => {
    for (const s of ['job_closed', ...SKIP_REASONS, 'missing_answer'] as const)
      expect(
        codeOf(() =>
          run('skipped', { event: 'undo_system_skip', actor: user, systemSkipReason: s }),
        ),
      ).toBe('undo_not_allowed');
    expect(codeOf(() => run('skipped', { event: 'undo_system_skip', actor: user }))).toBe(
      'undo_not_allowed',
    );
  });

  it('only the person takes it back, and with no reason', () => {
    for (const actor of [...SYSTEM_ACTORS, 'agent:outreach', EMAIL_OUTCOME_ACTOR] as const)
      expect(
        codeOf(() =>
          run('skipped', { event: 'undo_system_skip', actor, systemSkipReason: 'weak_match' }),
        ),
      ).toBe('undo_not_allowed');
    expect(
      codeOf(() =>
        run('skipped', {
          event: 'undo_system_skip',
          actor: user,
          systemSkipReason: 'weak_match',
          reason: 'user_action',
        }),
      ),
    ).toBe('reason_not_allowed');
  });

  it('it leaves skipped only', () => {
    for (const s of ['drafted', 'auto_ready', 'awaiting_review', 'withdrawn'] as const)
      expect(
        codeOf(() =>
          run(s, { event: 'undo_system_skip', actor: user, systemSkipReason: 'weak_match' }),
        ),
      ).toBe('edge_not_allowed');
  });
});
