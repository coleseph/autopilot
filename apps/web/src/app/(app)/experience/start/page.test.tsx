/** T-741 part 3: the start page shows each state of the one open note, and AI off shows the way back. */
import type { ExperienceNote } from '@autopilot/contracts';
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const data: { note: unknown; ai: boolean; fail: boolean } = { note: null, ai: true, fail: false };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/session.js', () => ({
  getSession: () => Promise.resolve({ aiAllowed: data.ai }),
}));
vi.mock('../../../../lib/experience-notes-api.js', () => ({
  loadCurrentNote: () =>
    Promise.resolve(
      data.fail ? { ok: false, code: null, reason: 'unavailable' } : { ok: true, value: data.note },
    ),
}));
vi.mock('./actions.js', () => ({
  startNoteAction: () => undefined,
  answerNoteAction: () => undefined,
  confirmNoteAction: () => undefined,
  deleteNoteAction: () => undefined,
}));

const { default: StartPage } = await import('./page.js');
const html = async (): Promise<string> => {
  const stream = await renderToReadableStream(await StartPage());
  await stream.allReady;
  return new Response(stream).text();
};
const NOTE: ExperienceNote = {
  id: '018f0000-0000-7000-8000-0000000000a1',
  label: 'club',
  status: 'ready',
  round: 1,
  question: null,
  errorCode: null,
  text: 'I ran the food drive.',
  reading: {
    title: 'Food drive',
    organisation: null,
    start: null,
    end: null,
    facts: [{ ref: 0, text: 'I ran the food drive.', about: 'did' }],
  },
  expiresAt: '2026-12-20T09:05:00.000Z',
};
const show = async (note: unknown, ai = true) => {
  data.note = note;
  data.ai = ai;
  data.fail = false;
  return html();
};

describe('start page (T-741)', () => {
  it('asks what the person has done, with the one fixed sentence under the box', async () => {
    const out = await show(null);
    expect(out).toContain('What have you done that you could talk about?');
    expect(out).toContain('Class project');
    expect(out).toContain(
      'We leave out contact details and anything about health, religion or background.',
    );
  });

  it('shows no box and a way to turn AI on when AI is off, and still offers writing by hand', async () => {
    const out = await show(null, false);
    expect(out).not.toContain('<textarea');
    expect(out).toContain('Turn on AI');
    expect(out).toContain('/experience#add-heading');
  });

  it('shows the reading, the question, a failure and the confirm card', async () => {
    expect(await show({ ...NOTE, status: 'reading', reading: null })).toContain(
      'Reading what you wrote',
    );
    const q = await show({ ...NOTE, status: 'question', question: 'What did you do yourself?' });
    expect(q).toContain('What did you do yourself?');
    expect(q).toContain('I would rather not say');
    expect(await show({ ...NOTE, status: 'failed', errorCode: 'nothing_found' })).toContain(
      'could not find anything',
    );
    const ready = await show(NOTE);
    expect(ready).toContain('Here is what I will write from');
    expect(ready).toContain('You have not said when.');
    expect(ready).toContain('Shown under');
    expect(ready).toContain('These are right');
    expect(ready).toContain('Kept until Dec 20, 09:05 UTC');
  });

  it('says plainly when the note cannot be loaded', async () => {
    data.fail = true;
    expect(await html()).toContain('Could not load your note');
  });
});
