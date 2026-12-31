/**
 * T-956 part 4: the draft step asks the person once (`answers_needed`), and their answer starts the
 * preparation again, which places the application afterwards.
 */
import { APPLICATION_EVENTS, type Actor, type ApplicationState } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { InvalidTransitionError, transition, type TransitionInput } from './transition.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const USER = '0190a0b0-0000-7000-8000-000000000002';
const user: Actor = `user:${USER}`;
const run = (state: ApplicationState, input: TransitionInput) =>
  transition({ id: APP, userId: USER, state, lane: 'auto' }, input);
const ids = { applicationId: APP, userId: USER };

describe('T-956 part 4: asking once at the draft step', () => {
  it('the ask moves a drafted application to needs_you and tells the person why', () => {
    const r = run('drafted', {
      event: 'raise_needs_you',
      actor: 'worker:placer',
      reason: 'answers_needed',
    });
    expect(r.to).toBe('needs_you');
    expect(r.effects).toEqual([
      { topic: 'notify.needs_you', payload: { ...ids, reason: 'answers_needed' } },
    ]);
  });

  it('answers_needed belongs to raise_needs_you alone', () => {
    for (const event of APPLICATION_EVENTS.filter((e) => e !== 'raise_needs_you')) {
      for (const state of ['drafted', 'auto_ready', 'awaiting_review', 'needs_you'] as const) {
        let code = 'accepted';
        try {
          run(state, { event, actor: 'system', reason: 'answers_needed', resumeTo: 'drafted' });
        } catch (err) {
          if (!(err instanceof InvalidTransitionError)) throw err;
          code = err.code;
        }
        expect(code, `${event} from ${state}`).not.toBe('accepted');
      }
    }
  });

  it('T-956 AC 4: the answer resumes to drafted and starts the preparation that places it again', () => {
    const r = run('needs_you', {
      event: 'resolve_needs_you',
      actor: user,
      reason: 'user_action',
      resumeTo: 'drafted',
    });
    expect(r.to).toBe('drafted');
    expect(r.effects).toEqual([{ topic: 'workflow.prepare_answers', payload: ids }]);
  });

  it('a resume to any other state keeps its effects: review keeps the answers it has', () => {
    const review = run('needs_you', {
      event: 'resolve_needs_you',
      actor: user,
      reason: 'user_action',
      resumeTo: 'awaiting_review',
    });
    expect(review.effects).toEqual([]);
    const auto = run('needs_you', {
      event: 'resolve_needs_you',
      actor: user,
      reason: 'user_action',
      resumeTo: 'auto_ready',
    });
    expect(auto.effects.map((e) => e.topic)).toEqual(['workflow.submit']);
  });
});
