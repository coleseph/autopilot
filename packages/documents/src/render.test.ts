/**
 * T-704 part 2 bounds (watchdog condition 5): every limit refuses with a typed error, and a render
 * touches neither the network nor the file system.
 */
import type { TailoredResume } from '@autopilot/core';
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RENDER_LIMITS, layoutResume, RenderRefusedError, renderResume } from './index.js';

const HEADER = { name: 'Sam Rivera', contact: ['sam@example.test', '555-0100'] };
const doc = (bullets: number, text = 'Moved the order service to PostgreSQL.'): TailoredResume => ({
  summary: null,
  sections: [
    {
      roleId: 'r1',
      header: {
        title: 'Engineer',
        employer: 'Acme',
        startDate: '2020-01',
        endDate: null,
        isCurrent: true,
      },
      bullets: Array.from({ length: bullets }, () => ({ text, factIds: ['f1'] })),
    },
  ],
  skills: ['PostgreSQL'],
});
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    if (err instanceof RenderRefusedError) return err.code;
    throw err;
  }
  return undefined;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('T-844: every kind of evidence prints under its own heading', () => {
  const section = (roleId: string, kind?: 'project' | 'education' | 'volunteer') => ({
    roleId,
    header: {
      title: `Entry ${roleId}`,
      employer: null,
      startDate: null,
      endDate: null,
      isCurrent: false,
      kind,
    },
    bullets: [{ text: `Line ${roleId}`, factIds: ['f1'] }],
  });
  const lines = (sections: TailoredResume['sections']) =>
    layoutResume(HEADER, { summary: null, sections, skills: [] })
      .filter((b) => b.kind === 'heading' || b.kind === 'role')
      .map((b) => b.text);

  it('groups entries of one kind, in the order the document brings the kinds', () => {
    expect(
      lines([
        section('1'),
        section('2', 'volunteer'),
        section('3', 'project'),
        section('4', 'volunteer'),
        section('5', 'education'),
      ]),
    ).toEqual([
      'Experience',
      'Entry 1',
      'Volunteering and activities',
      'Entry 2',
      'Entry 4',
      'Projects',
      'Entry 3',
      'Education',
      'Entry 5',
    ]);
  });

  it('prints no Experience heading without a job', () => {
    expect(lines([section('1', 'project')])).toEqual(['Projects', 'Entry 1']);
  });
});

describe('renderResume bounds', () => {
  it('renders a normal resume deterministically', () => {
    const a = renderResume(HEADER, doc(5));
    const b = renderResume(HEADER, doc(5));
    expect(a.pdf.sha256).toBe(b.pdf.sha256);
    expect(a.docx.sha256).toBe(b.docx.sha256);
    expect(
      renderResume({ ...HEADER, contact: ['other@example.test'] }, doc(5)).pdf.sha256,
    ).not.toBe(a.pdf.sha256);
  });

  it('refuses too many blocks, too much text, too many pages and too many bytes', () => {
    expect(code(() => renderResume(HEADER, doc(DEFAULT_RENDER_LIMITS.maxBlocks + 1)))).toBe(
      'too_many_blocks',
    );
    expect(
      code(() =>
        renderResume(HEADER, doc(2, 'x'.repeat(10)), {
          ...DEFAULT_RENDER_LIMITS,
          maxTextChars: 30,
        }),
      ),
    ).toBe('too_much_text');
    expect(code(() => renderResume(HEADER, doc(200)))).toBe('too_many_pages');
    expect(
      code(() => renderResume(HEADER, doc(3), { ...DEFAULT_RENDER_LIMITS, maxBytes: 100 })),
    ).toBe('too_large');
  });

  it('refuses a render that runs past its time budget', () => {
    let t = 0;
    const clock = () => (t += 1_500);
    expect(code(() => renderResume(HEADER, doc(3), DEFAULT_RENDER_LIMITS, clock))).toBe('timeout');
  });

  it('makes no network or file system call', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const fsSpies = (
      ['readFileSync', 'writeFileSync', 'openSync', 'readdirSync', 'existsSync'] as const
    ).map((m) => vi.spyOn(fs, m));
    renderResume(HEADER, doc(10));
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const s of fsSpies) expect(s).not.toHaveBeenCalled();
  });
});
