/**
 * T-510: evidence for ASVS V2.1.2. Every cross-field rule in docs/security/cross-field-rules.md that
 * no earlier test exercised directly. Each title names the rule's code.
 */
import {
  experienceFactUpdate,
  experienceItemUpdate,
  needsYouResolve,
  practiceAnswer,
  storiesEdit,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { validateStandard, type IntentRow } from '../src/answers/service';
import { checkDates } from '../src/experience/service';

const codeOf = (fn: () => void): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (e) {
    const details = (e as { details?: { code: string }[] }).details;
    return details?.[0]?.code;
  }
};
const month = (date: string) => ({ date, precision: 'month' as const });
const ID = '00000000-0000-4000-8000-000000000001';

describe('T-510 ASVS V2.1.2 cross-field rules', () => {
  it('T-510: test for ASVS V2.1.2 experience end_before_start and current_with_end', () => {
    expect(
      codeOf(() => {
        checkDates({ start: month('2024-05-01'), end: month('2024-04-01') });
      }),
    ).toBe('end_before_start');
    expect(
      codeOf(() => {
        checkDates({ isCurrent: true, end: month('2024-04-01') });
      }),
    ).toBe('current_with_end');
    expect(
      codeOf(() => {
        checkDates({ start: month('2024-04-01'), end: month('2024-04-01') });
      }),
    ).toBe(undefined);
    // A patch that sets only the end is checked against the stored start.
    const stored = { startDate: '2024-05-01', endDate: null, isCurrent: false } as Parameters<
      typeof checkDates
    >[1];
    expect(
      codeOf(() => {
        checkDates({ end: month('2024-01-01') }, stored);
      }),
    ).toBe('end_before_start');
  });

  it('T-510: test for ASVS V2.1.2 an answer must fit its intent answer type', () => {
    const intent = (answerType: string): IntentRow => ({
      id: ID,
      key: 'k',
      label: 'l',
      answerType,
      sensitivity: 'S1',
    });
    expect(
      codeOf(() => {
        validateStandard(intent('yes_no'), 'maybe');
      }),
    ).toBe('invalid_yes_no');
    expect(
      codeOf(() => {
        validateStandard(intent('yes_no'), 'yes');
      }),
    ).toBe(undefined);
    expect(
      codeOf(() => {
        validateStandard(intent('number'), 'ten');
      }),
    ).toBe('invalid_number');
    expect(
      codeOf(() => {
        validateStandard(intent('number'), '10');
      }),
    ).toBe(undefined);
  });

  it('T-510: test for ASVS V2.1.2 a practice answer is text, or a file with its duration, never both', () => {
    const body = practiceAnswer.body;
    expect(body.safeParse({ text: 'hi' }).success).toBe(true);
    expect(body.safeParse({ fileId: ID, durationMs: 1000 }).success).toBe(true);
    expect(body.safeParse({ text: 'hi', fileId: ID, durationMs: 1000 }).success).toBe(false);
    expect(body.safeParse({ fileId: ID }).success).toBe(false);
    expect(body.safeParse({ durationMs: 1000 }).success).toBe(false);
    expect(body.safeParse({}).success).toBe(false);
  });

  it('T-510: test for ASVS V2.1.2 only a needs-you answer takes text, and it must have some', () => {
    const body = needsYouResolve.body;
    expect(body.safeParse({ action: 'answer', text: 'yes', save: true }).success).toBe(true);
    expect(body.safeParse({ action: 'answer' }).success).toBe(false);
    expect(body.safeParse({ action: 'done', text: 'x' }).success).toBe(false);
    expect(body.safeParse({ action: 'withdraw', save: false }).success).toBe(false);
    expect(body.safeParse({ action: 'done' }).success).toBe(true);
  });

  it('T-510: test for ASVS V2.1.2 a patch changes at least one field', () => {
    for (const c of [experienceItemUpdate, experienceFactUpdate, storiesEdit])
      expect(c.body.safeParse({}).success, c.id).toBe(false);
  });
});
