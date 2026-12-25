import { describe, expect, it } from 'vitest';
import type { AnswerItem } from './api.js';
import { answerRow, STANDARD_QUESTIONS, unansweredStandard } from './view.js';

const saved = (intentKey: string, answerType = 'text'): AnswerItem => ({
  intentKey,
  label: intentKey,
  answerType,
  value: 'yes',
  source: 'user',
  confirmedAt: null,
});

describe('standard questions on the Answers screen', () => {
  it('offers every standard question to a new user, name first', () => {
    expect(unansweredStandard([])).toEqual(STANDARD_QUESTIONS);
    expect(STANDARD_QUESTIONS[0]?.intentKey).toBe('first_name');
  });

  it('drops a question once it has a saved answer', () => {
    const left = unansweredStandard([saved('first_name'), saved('phone')]);
    expect(left.map((q) => q.intentKey)).not.toContain('phone');
    expect(left).toHaveLength(STANDARD_QUESTIONS.length - 2);
  });

  it('marks a yes or no answer so it is edited as a choice', () => {
    expect(answerRow(saved('work_authorization', 'yes_no')).yesNo).toBe(true);
    expect(answerRow(saved('first_name')).yesNo).toBe(false);
  });
});
