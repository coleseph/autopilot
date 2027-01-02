/** T-754 D7: the browser computes the same saved-question key that T-956 stores. */
import { describe, expect, it } from 'vitest';
import { questionKey } from '../form/signature.js';
import type { StepField } from './layout.js';
import { questionKeyOfStep } from './question.js';

const field = (over: Partial<StepField>): StepField => ({
  id: '#f',
  family: 'text',
  label: 'Why do you want to work here?',
  groupLabel: '',
  name: 'q_1',
  htmlId: 'f',
  autocomplete: '',
  type: 'text',
  required: false,
  choices: [],
  ...over,
});

describe('questionKeyOfStep (T-754 D7)', () => {
  it('a text question has the key of its label', () => {
    expect(questionKeyOfStep(field({}))).toBe(
      questionKey({ family: 'text', label: 'Why do you want to work here?', options: [] }),
    );
  });

  it('a radio group and a select are single choices over every option', () => {
    const choices = [
      { selector: '#y', label: 'Yes' },
      { selector: '#n', label: 'No' },
    ];
    const want = questionKey({ family: 'single', label: 'Over 18?', options: ['Yes', 'No'] });
    expect(questionKeyOfStep(field({ family: 'radio', label: 'Over 18?', choices }))).toBe(want);
    expect(questionKeyOfStep(field({ family: 'select', label: 'Over 18?', choices }))).toBe(want);
  });

  it('one more option is another question', () => {
    const two = [
      { selector: '', label: 'Yes' },
      { selector: '', label: 'No' },
    ];
    const three = [...two, { selector: '', label: 'Maybe' }];
    expect(questionKeyOfStep(field({ family: 'select', choices: two }))).not.toBe(
      questionKeyOfStep(field({ family: 'select', choices: three })),
    );
  });

  it('checkbox groups are multi choices; a file slot and a lone box keep their family', () => {
    expect(questionKeyOfStep(field({ family: 'checkboxes' }))).toMatch(/^q1:multi:/u);
    expect(questionKeyOfStep(field({ family: 'checkbox' }))).toMatch(/^q1:boolean:/u);
    expect(questionKeyOfStep(field({ family: 'file' }))).toMatch(/^q1:file:/u);
    expect(questionKeyOfStep(field({ family: 'long_text' }))).toMatch(/^q1:long_text:/u);
  });
});
