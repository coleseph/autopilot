/** The Answers page asks the standard questions that have no answer, and keeps the saved ones apart. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AnswerItem } from '../../../lib/answers-api.js';

const answers: { items: AnswerItem[] } = { items: [] };
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../lib/answers-api.js', () => ({
  loadAnswers: () => Promise.resolve({ ok: true, value: answers.items }),
}));
vi.mock('./actions.js', () => ({ saveAnswerAction: () => undefined }));

const { default: AnswersPage } = await import('./page.js');
const html = async (): Promise<string> =>
  renderToStaticMarkup(await AnswersPage({ searchParams: Promise.resolve({}) }));

describe('Answers page', () => {
  it('gives a new user a form for name, phone and work authorization, with no choice made', async () => {
    answers.items = [];
    const page = await html();
    expect(page).toContain('Standard questions to answer');
    expect(page).toContain('First name');
    expect(page).toContain('type="tel"');
    expect(page).toContain('<option value="" selected="">Choose an answer</option>');
    expect(page).not.toContain('Saved answers');
  });

  it('moves an answered question to the saved list and keeps its choice', async () => {
    answers.items = [
      {
        intentKey: 'work_authorization',
        label: 'Are you authorized to work?',
        answerType: 'yes_no',
        value: 'yes',
        source: 'user',
        confirmedAt: null,
      },
    ];
    const page = await html();
    expect(page).toContain('Saved answers');
    expect(page).not.toContain('id="standard-work_authorization"');
    expect(page).toContain('<option value="yes" selected="">Yes</option>');
  });
});
