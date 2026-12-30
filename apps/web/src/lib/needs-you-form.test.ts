import { describe, expect, it } from 'vitest';
import { answerFromForm } from './needs-you-form.js';

describe('needs-you answer form (T-956)', () => {
  it('sends "use for every employer" only with a saved answer', () => {
    expect(answerFromForm('A story', 'save', 'yes')).toEqual({
      action: 'answer',
      text: 'A story',
      save: true,
      reuseEverywhere: true,
    });
    expect(answerFromForm('A story', 'save', '')).toEqual({
      action: 'answer',
      text: 'A story',
      save: true,
    });
    expect(answerFromForm('Once', 'once', 'yes')).toEqual({
      action: 'answer',
      text: 'Once',
      save: false,
    });
  });
  it('caps the answer at the contract limit', () => {
    expect(answerFromForm('x'.repeat(5000), 'once', '').text).toHaveLength(4000);
  });
});
