/** T-867 AC 3: the page is a form that posts, so it works without scripts and shows the same count. */
import { START_NOTICE, type StartAnswer } from '@autopilot/contracts';
import { START_COPY } from '@autopilot/app-client/start';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { chatState } from '../lib/start-chat.js';
import { StartChat } from './start-chat.js';

const copy = { ...START_COPY, examples: [...START_COPY.examples] };
const act = (prev: ReturnType<typeof chatState>) => Promise.resolve(prev);

const empty: StartAnswer = {
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  rulesOnly: false,
  choice: null,
  lines: [{ id: 'ask_titles', text: 'What kind of work are you looking for?' }],
  next: null,
  panel: [],
  payCheck: null,
};

const counted: StartAnswer = {
  ...empty,
  count: { is: 'ok', fits: 412, depends: 236 },
  state: {
    v: 1,
    facts: {
      titles: {
        value: ['11111111-1111-4111-8111-111111111111'],
        origin: 'said',
        confirmed: false,
      },
    },
    asked: ['level'],
    skipped: [],
    declined: [],
  },
  lines: [{ id: 'count', text: '412 jobs fit that.' }],
  next: {
    is: 'ask',
    questions: [
      {
        fact: 'level',
        line: { id: 'q_level', text: 'Which level are you looking for?' },
        answers: [{ label: 'Senior', value: 'senior' }],
      },
    ],
  },
  panel: [{ fact: 'titles', label: 'Work', text: 'Backend Engineer' }],
};

const html = (answer: StartAnswer): string =>
  renderToStaticMarkup(
    <StartChat
      initial={chatState({ answer })}
      copy={copy}
      notice={START_NOTICE.message}
      saveHref="/keep"
      act={act}
    />,
  );

describe('T-867: the landing page chat', () => {
  it('T-867 AC 3: opens on one question, one box, three examples and the line that says it is software', () => {
    const page = html(empty);
    expect(page).toContain('What jobs are you looking for?');
    expect(page).toContain('<textarea name="text"');
    expect(page).toContain('This is software, not a person.');
    for (const e of START_COPY.examples) expect(page).toContain(`value="${e}"`);
    expect(page).not.toContain('Save this and start applying');
  });

  it('T-867 AC 3: shows the count, the question with tappable answers and Skip, and the panel with Remove', () => {
    const page = html(counted);
    expect(page).toContain('412 jobs fit that.');
    expect(page).toContain('Which level are you looking for?');
    expect(page).toContain('name="tap"');
    expect(page).toContain('{&quot;level&quot;:&quot;senior&quot;}');
    expect(page).toContain('value="level" name="skip"');
    expect(page).toContain('Backend Engineer');
    expect(page).toContain('value="titles" name="remove"');
    expect(page).toContain('name="shown" value="412"');
    expect(page).toContain('href="/keep"');
  });

  it('asks base pay or commission before any pay is saved (AC 6)', () => {
    const page = html({
      ...empty,
      payCheck: { amount: 90000, period: 'year', currency: 'USD' },
      lines: [{ id: 'ask_pay_basis', text: 'Is $90,000 a year your base pay?' }],
    });
    expect(page).toContain('Base pay only');
    expect(page).toContain('Base pay and commission');
    expect(page).toContain('name="payBasis"');
  });

  it('loads nothing from another site', () => {
    expect(html(empty)).not.toMatch(/(src|href|action)="https?:\/\//u);
  });
});
