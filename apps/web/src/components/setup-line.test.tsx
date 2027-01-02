/** Today's line back to onboarding (T-853 D4, D5): while the start lasts, then for a due step. */
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

let view: unknown = null;
let start = false;
vi.mock('../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../lib/guest-offer-api.js', () => ({ hasStart: () => start }));
vi.mock('../lib/onboarding-api.js', () => ({
  loadOnboarding: () =>
    Promise.resolve(
      view === null ? { ok: false, reason: 'unavailable' } : { ok: true, value: view },
    ),
}));
const { SetupLine } = await import('./setup-line.js');

const html = async () => {
  const stream = await renderToReadableStream(await SetupLine());
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
};
const step = (id: string, status: string, label = id) => ({ id, label, skippable: false, status });
const START = ['titles', 'profile', 'targets', 'ai_consent', 'resume', 'fact_review'];

describe('Today setup line (T-853)', () => {
  it('says where the start stands and links back, and says nothing when it cannot load', async () => {
    view = {
      steps: START.map((id, n) => step(id, n < 3 ? 'done' : n === 3 ? 'current' : 'upcoming')),
      currentStep: 'ai_consent',
      complete: false,
    };
    const page = await html();
    expect(page).toContain('Finish setting up: step 4 of 6, about 5 minutes left.');
    expect(page).toContain('href="/onboarding"');
    view = null;
    expect(await html()).toBe('');
  });

  it('after the start names the first due step once, and gives way to the keep line', async () => {
    view = {
      steps: [
        ...START.map((id) => step(id, 'done')),
        step('standard_questions', 'current', 'Standard application questions'),
      ],
      currentStep: 'standard_questions',
      complete: false,
      due: ['standard_questions'],
    };
    expect(await html()).toContain(
      'Before your first application goes: standard application questions.',
    );
    view = { ...(view as object), due: [] };
    expect(await html()).toBe('');
    start = true;
    expect(await html()).toBe('');
  });
});
