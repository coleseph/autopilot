/**
 * T-704 part 2 bounds (watchdog condition 5): every limit refuses with a typed error, and a render
 * touches neither the network nor the file system.
 */
import type { TailoredResume } from '@autopilot/core';
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RENDER_LIMITS, RenderRefusedError, renderResume } from './index.js';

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
