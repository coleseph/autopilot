/**
 * The resume and fact review cards on /onboarding (T-853 part 3): the import's state in closed
 * words, the upload only with AI allowed, and each waiting resume fact once with its two buttons.
 */
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const state = {
  imp: { ok: true, value: { status: 'done' } } as unknown,
  bank: { ok: true, value: { items: [], otherFacts: [] } } as unknown,
  ai: true,
};
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../lib/session.js', () => ({
  getSession: () => Promise.resolve({ aiAllowed: state.ai }),
}));
vi.mock('../../../lib/experience-api.js', () => ({
  loadImport: () => Promise.resolve(state.imp),
  loadBank: () => Promise.resolve(state.bank),
}));
vi.mock('../../../components/turn-on-ai.js', () => ({
  TurnOnAi: ({ what }: { what: string }) => <p data-ai-off>{what}</p>,
}));
vi.mock('./actions.js', () => ({
  onboardingFactAction: () => undefined,
  onboardingImportAction: () => undefined,
}));

const { ResumeCard, FactReviewCard } = await import('./evidence-cards.js');

const render = async (node: React.ReactElement) => {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
};
const fact = (id: string, text: string, more: object = {}) => ({
  id,
  text,
  origin: 'resume',
  verified: false,
  neverUse: false,
  ...more,
});

describe('the resume card (T-853 part 3)', () => {
  it('offers the upload with AI allowed, and the way without a resume either way', async () => {
    state.ai = true;
    const on = await render(<ResumeCard q={{}} />);
    expect(on).toContain('Upload my resume');
    expect(on).toContain('href="/experience/start"');
    state.ai = false;
    const off = await render(<ResumeCard q={{}} />);
    expect(off).toContain('data-ai-off');
    expect(off).not.toContain('Upload my resume');
    expect(off).toContain('href="/experience/start"');
    state.ai = true;
  });

  it('shows the import as read, still reading, failed or not loaded', async () => {
    state.imp = { ok: true, value: { status: 'done' } };
    expect(await render(<ResumeCard q={{ import: ID }} />)).toContain('Your resume has been read.');
    state.imp = { ok: true, value: { status: 'parsing' } };
    const reading = await render(<ResumeCard q={{ import: ID }} />);
    expect(reading).toContain('Reading your resume.');
    expect(reading).toContain('Check again');
    state.imp = { ok: true, value: { status: 'failed', errorCode: 'unreadable' } };
    expect(await render(<ResumeCard q={{ import: ID }} />)).toContain('role="alert"');
    state.imp = { ok: false, reason: 'unavailable' };
    expect(await render(<ResumeCard q={{ import: ID }} />)).toContain('role="alert"');
  });

  it('ignores an import id that is not one, and shows a refusal as an alert', async () => {
    expect(await render(<ResumeCard q={{ import: 'x' }} />)).not.toContain('role="status"');
    expect(await render(<ResumeCard q={{ resume: 'import_type' }} />)).toContain('role="alert"');
  });
});

describe('the fact review card (T-853 part 3)', () => {
  it('lists each waiting resume fact once with its two buttons', async () => {
    state.bank = {
      ok: true,
      value: {
        items: [
          { facts: [fact('a', 'Led the billing move'), fact('b', 'Done', { verified: true })] },
        ],
        otherFacts: [fact('c', 'Own words', { origin: 'user' }), fact('d', 'Ran a club')],
      },
    };
    const page = await render(<FactReviewCard q={{}} />);
    expect(page).toContain('2 facts wait');
    expect(page).toContain('Led the billing move');
    expect(page).toContain('Ran a club');
    expect(page).not.toContain('Own words');
    expect(page.match(/This is right/g)?.length).toBe(4);
  });

  it('says so when nothing waits, and shows what the last press did', async () => {
    state.bank = {
      ok: true,
      value: { items: [], otherFacts: [fact('a', 'One', { verified: true })] },
    };
    const empty = await render(<FactReviewCard q={{ facts: 'verified' }} />);
    expect(empty).toContain('Nothing here may be used yet.');
    expect(empty).toContain('Confirmed. We may use it now.');
    state.bank = { ok: true, value: { items: [], otherFacts: [fact('a', 'One')] } };
    expect(await render(<FactReviewCard q={{}} />)).toContain('One fact waits');
    expect(await render(<FactReviewCard q={{ facts: 'not_found' }} />)).toContain('role="alert"');
    state.bank = { ok: false, reason: 'unavailable' };
    expect(await render(<FactReviewCard q={{}} />)).toContain('role="alert"');
  });
});
