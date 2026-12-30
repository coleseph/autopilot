import { ApiError } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { stepFailureText, FAILURE_TEXT } from './onboarding/index.js';
import { reasonOf } from './outcome.js';

const conflict = (code?: string) =>
  new ApiError(409, {
    error: {
      code: 'conflict',
      message: 'x',
      traceId: 't',
      ...(code === undefined ? {} : { details: [{ path: 'step', code }] }),
    },
  });

describe('a step whose work is not finished', () => {
  it('is told apart from a step that was already recorded', () => {
    expect(reasonOf(conflict('precondition_unmet'))).toBe('invalid');
    expect(reasonOf(conflict('state'))).toBe('limit_reached');
    expect(reasonOf(conflict())).toBe('limit_reached');
  });

  it('says what is missing when the step knows, and falls back when it does not', () => {
    expect(stepFailureText('standard_questions', 'invalid')).toContain('Self-ID');
    expect(stepFailureText('targets', 'invalid')).toBe(FAILURE_TEXT.invalid);
    expect(stepFailureText('standard_questions', 'limit_reached')).toBe(FAILURE_TEXT.limit_reached);
  });
});
