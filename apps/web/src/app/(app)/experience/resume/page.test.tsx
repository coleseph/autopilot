/** T-741 part 3: the first resume page prints each entry under its heading, and says what is missing. */
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const data: { res: unknown } = { res: null };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/experience-notes-api.js', () => ({
  loadFirstResume: () => Promise.resolve(data.res),
}));
vi.mock('./actions.js', () => ({ downloadFirstResumeAction: () => undefined }));
vi.mock('@autopilot/ui', async (orig: () => Promise<Record<string, unknown>>) => ({
  ...(await orig()),
  ActionForm: ({ submitLabel }: { submitLabel: string }) => <button>{submitLabel}</button>,
}));

const { default: Page } = await import('./page.js');
const html = async (res: unknown): Promise<string> => {
  data.res = res;
  const stream = await renderToReadableStream(await Page());
  await stream.allReady;
  return new Response(stream).text();
};
const section = (kind: string, title: string, over: object = {}) => ({
  itemId: '018f0000-0000-7000-8000-0000000000a1',
  kind,
  title,
  employer: 'Chess club',
  startDate: '2025-06-01',
  endDate: null,
  isCurrent: true,
  lines: [{ factId: '018f0000-0000-7000-8000-0000000000a2', text: 'I ran the food drive.' }],
  ...over,
});

describe('first resume page (T-741)', () => {
  it('prints entries under the right heading only, with the file buttons', async () => {
    const out = await html({
      ok: true,
      value: { sections: [section('volunteer', 'Food drive')], skills: ['Excel'], leftOut: [] },
    });
    expect(out).toContain('Volunteering and activities');
    expect(out).not.toContain('<h2 id="h-role">');
    expect(out).toContain('I ran the food drive.');
    expect(out).toContain('Jun 2025 to Present');
    expect(out).toContain('Excel');
    expect(out).toContain('Download PDF');
    expect(out).toContain('Download Word file');
  });

  it('says how many lines were left out, and what to do with no lines', async () => {
    const left = await html({
      ok: true,
      value: {
        sections: [section('role', 'Barista')],
        skills: [],
        leftOut: [{ factId: '018f0000-0000-7000-8000-0000000000a2', code: 'x' }],
      },
    });
    expect(left).toContain('One line was');
    const empty = await html({ ok: true, value: { sections: [], skills: [], leftOut: [] } });
    expect(empty).toContain('no confirmed lines');
    expect(empty).toContain('/experience/start');
    const failed = await html({ ok: false, code: 'name_missing', reason: 'limit_reached' });
    expect(failed).toContain('needs your name');
  });
});
