import {
  experienceNotesConfirm,
  experienceNotesCreate,
  experienceResumeFile,
} from '@autopilot/contracts';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { form, R1, redirectOf, useWebHarness } from './harness.js';

const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const start = await import('../../apps/web/src/app/(app)/experience/start/actions.js');
const resume = await import('../../apps/web/src/app/(app)/experience/resume/actions.js');

const NOTE = {
  id: R1,
  label: 'club' as const,
  status: 'ready' as const,
  round: 1 as const,
  question: null,
  errorCode: null,
  text: 'I ran the food drive.',
  reading: null,
  expiresAt: '2026-12-20T00:00:00.000Z',
};
const CONFIRM = { id: R1, ids: { itemId: R1, factIds: [R1] } };
const PDF = 'JVBERg=='; // "%PDF"
const fake = {
  ownsNote: () => Promise.resolve(true),
  create: () => Promise.resolve({ ...NOTE, status: 'reading' as const }),
  current: () => Promise.resolve(NOTE),
  answer: () => Promise.resolve(NOTE),
  confirm: () => Promise.resolve(CONFIRM.ids),
  delete: () => Promise.resolve(),
};
const documents = {
  resumeFile: () => Promise.resolve(null as never),
  ensureResume: () => Promise.resolve(null),
  firstResume: () => Promise.resolve({ sections: [], skills: [], leftOut: [] }),
  firstResumeFile: (_u: string, format: string) =>
    Promise.resolve({
      filename: `resume.${format}`,
      mimeType: 'application/pdf',
      sha256: createHash('sha256').update(Buffer.from(PDF, 'base64')).digest('hex'),
      size: 4,
      contentBase64: PDF,
    }),
};
const api = useWebHarness({ experienceNotes: fake, documents });
const prev = { error: null, askAboutWork: false, values: {} } as const;
const detail = (code: string) => [{ path: 'text', code, message: 'planted' }];

describe('start without a resume actions (T-741 part 3)', () => {
  it('starts a note and goes back to the page; refuses a bad label before the API', async () => {
    expect(
      await redirectOf(() =>
        start.startNoteAction(prev, form({ label: 'club', text: 'I ran it.' })),
      ),
    ).toBe('/experience/start');
    const bad = await start.startNoteAction(prev, form({ label: 'job', text: 'I ran it.' }));
    expect(bad.error).not.toBeNull();
    expect(
      api.current().calls.filter((c) => c.startsWith('POST /v1/experience/notes')),
    ).toHaveLength(1);
  });

  it('keeps the words in the answer when the screen is unsure or consent is missing', async () => {
    api.current().failNext({
      route: experienceNotesCreate,
      code: 'invalid_request',
      details: detail('write_by_hand'),
    });
    const r = await start.startNoteAction(prev, form({ label: 'club', text: 'my words' }));
    expect(r.error).toContain('by hand');
    expect(r.values).toEqual({ label: 'club', text: 'my words' });
    api.current().failNext({
      route: experienceNotesCreate,
      code: 'conflict',
      details: detail('ai_consent_required'),
    });
    expect((await start.startNoteAction(prev, form({ label: 'club', text: 'x' }))).error).toContain(
      'Allow AI',
    );
    expect(JSON.stringify(r)).not.toContain('planted');
  });

  it('answers, skips and deletes', async () => {
    expect(
      await redirectOf(() =>
        start.answerNoteAction(prev, form({ noteId: R1, text: 'I wrote it.' })),
      ),
    ).toBe('/experience/start');
    expect(
      await redirectOf(() => start.answerNoteAction(prev, form({ noteId: R1, skip: '1' }))),
    ).toBe('/experience/start');
    expect(
      (await start.answerNoteAction(prev, form({ noteId: 'x', text: 'a' }))).error,
    ).not.toBeNull();
    expect(await redirectOf(() => start.deleteNoteAction(form({ noteId: R1 })))).toBe(
      '/experience/start',
    );
  });

  it('confirms and goes to the resume; refuses an empty title before the API', async () => {
    const ok = form({
      noteId: R1,
      round: '1',
      kind: 'volunteer',
      title: 'Food drive',
      'ref-0': '0',
      'line-0': 'I ran the food drive.',
      'line-new': 'I made the poster.',
    });
    expect(await redirectOf(() => start.confirmNoteAction(prev, ok))).toBe('/experience/resume');
    const none = await start.confirmNoteAction(
      prev,
      form({ noteId: R1, round: '1', kind: 'volunteer', title: '', 'line-0': 'x lines' }),
    );
    expect(none.error).not.toBeNull();
  });
});

describe('the screen on the confirm step (T-741 D11)', () => {
  const lines = {
    noteId: R1,
    round: '1',
    kind: 'project',
    title: 'Bike shop',
    'line-0': 'I coach a team.',
  };
  it('asks the one fixed question for an unsure text and keeps the edits', async () => {
    api.current().failNext({
      route: experienceNotesConfirm,
      code: 'invalid_request',
      details: detail('screen_unsure'),
    });
    const r = await start.confirmNoteAction(prev, form(lines));
    expect(r.askAboutWork).toBe(true);
    expect(r.error).toBe(
      'Is this about your work, and not about your own health, religion or background?',
    );
    expect(r.values['line-0']).toBe('I coach a team.');
    // A yes goes to the API with the mark flag, and then on to the resume.
    expect(
      await redirectOf(() => start.confirmNoteAction(prev, form({ ...lines, aboutWork: '1' }))),
    ).toBe('/experience/resume');
  });

  it('offers the text without the cut part and never says what was cut', async () => {
    api.current().failNext({
      route: experienceNotesConfirm,
      code: 'invalid_request',
      details: detail('screen_cut'),
    });
    const r = await start.confirmNoteAction(
      prev,
      form({ ...lines, 'line-0': 'I ran the club. My SSN is 123-45-6789.' }),
    );
    expect(r.askAboutWork).toBe(false);
    expect(r.values['line-0']).not.toContain('6789');
    expect(r.error).not.toMatch(/phone|health|religion|number/i);
  });
});

describe('first resume download (T-741 part 3)', () => {
  const ok = { ok: true } as const;
  it('saves a file whose bytes match the digest', async () => {
    const r = await resume.downloadFirstResumeAction(ok, form({ format: 'docx' }));
    expect(r).toMatchObject({ ok: true, download: { filename: 'resume.docx' } });
  });

  it('words a refusal without the API text', async () => {
    api.current().failNext({
      route: experienceResumeFile,
      code: 'conflict',
      details: detail('name_missing'),
    });
    const r = await resume.downloadFirstResumeAction(ok, form({ format: 'pdf' }));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain('name');
    expect(JSON.stringify(r)).not.toContain('planted');
  });
});
