/**
 * Guards over the sources of the step filler (T-754 D3, D5, D6). They read the files as text, so
 * they hold for code no unit test happens to run. The bundle test (packages/ats-adapters) checks
 * the same rules on what is built.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = dirname(fileURLToPath(import.meta.url));
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

/** Source without comments and string contents, so words in prose do not count. */
function code(file: string): string {
  return readFileSync(join(DIR, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

const hits = (file: string, pattern: RegExp): string[] => code(file).match(pattern) ?? [];

describe('step sources: what the step filler can do to a page (T-754 AC 1)', () => {
  it('there is exactly one press, in press-choice.ts', () => {
    const where = FILES.filter((f) => hits(f, /\.click\??\.?\(/g).length > 0);
    expect(where).toEqual(['press-choice.ts']);
    expect(hits('press-choice.ts', /\.click\??\.?\(/g)).toHaveLength(1);
  });

  it('no file submits, builds a keyboard, mouse, pointer or submit event, or moves the focus', () => {
    const banned =
      /requestSubmit|\.submit\(|SubmitEvent|KeyboardEvent|MouseEvent|PointerEvent|CustomEvent|\.focus\(|\.blur\(|eval\(|new Function\(/g;
    for (const f of FILES) expect([f, hits(f, banned)]).toEqual([f, []]);
  });

  it('events are dispatched in one place, and only input and change', () => {
    const where = FILES.filter((f) => hits(f, /dispatchEvent\(/g).length > 0);
    expect(where).toEqual(['write.ts']);
    expect(hits('write.ts', /dispatchEvent\(/g)).toHaveLength(1);
    expect(readFileSync(join(DIR, 'write.ts'), 'utf8')).toContain(
      "for (const type of ['input', 'change'] as const)",
    );
  });

  it('one listener is added, in listener.ts, and no timer or observer exists', () => {
    const where = FILES.filter((f) => hits(f, /\.addEventListener\(/g).length > 0);
    expect(where).toEqual(['listener.ts']);
    expect(hits('listener.ts', /\.addEventListener\(/g)).toHaveLength(1);
    const later =
      /setTimeout|setInterval|requestAnimationFrame|MutationObserver|IntersectionObserver/g;
    for (const f of FILES) expect([f, hits(f, later)]).toEqual([f, []]);
  });

  it('nothing imports the form executor, the submit step or a driver that can click', () => {
    for (const f of FILES) {
      const imports = [...readFileSync(join(DIR, f), 'utf8').matchAll(/from\s+'([^']+)'/g)].map(
        (m) => m[1] ?? '',
      );
      for (const i of imports) {
        expect(i).not.toMatch(/run\/|driver\/(dom|playwright)|adapter\.js|plan\/|guard\//);
        expect(i.startsWith('.')).toBe(true);
      }
    }
  });
});

describe('step sources: empty or not, and nothing else (T-754 AC 4)', () => {
  const held = /\.(value|checked|files)\b/g;

  it('only is-empty.ts looks at what a control holds', () => {
    const readers = FILES.filter((f) => f !== 'write.ts' && hits(f, held).length > 0);
    expect(readers).toEqual(['is-empty.ts']);
  });

  it('write.ts only assigns, and reads nothing but its own new file list', () => {
    const src = code('write.ts');
    const all = src.match(held) ?? [];
    const assigned = src.match(/\.(value|checked|files)\s*=(?!=)/g) ?? [];
    const own = src.match(/transfer\.files\b/g) ?? [];
    expect(all.length).toBe(assigned.length + own.length);
    expect(own).toHaveLength(1);
  });

  it('the check and the write cannot be separated: nothing here is asynchronous (W2 condition 3)', () => {
    const asyncWords = /\basync\b|\bawait\b|\bPromise\b|\.then\(/g;
    for (const f of ['is-empty.ts', 'write.ts', 'driver.ts', 'press-choice.ts', 'fill-step.ts'])
      expect([f, hits(f, asyncWords)]).toEqual([f, []]);
  });

  it('every write in the driver follows an empty check in the same function', () => {
    const src = code('driver.ts');
    const pairs: [string, string][] = [
      ['textIsEmpty(', 'writeText('],
      ['selectIsEmpty(', 'writeOption('],
      ['groupIsEmpty(', 'pressChoice('],
      ['fileIsEmpty(', 'writeFile('],
    ];
    for (const [check, write] of pairs) {
      const then = src.indexOf(write);
      const at = src.lastIndexOf(check, then);
      expect(at).toBeGreaterThan(0);
      expect(then).toBeGreaterThan(at);
      // The check and the write are in the same method: no method ends between them.
      expect(src.slice(at, then)).not.toMatch(/\n {4}\},\n/);
      // No other write sits between a check and its own write.
      const between = src.slice(at, then);
      for (const [, other] of pairs) if (other !== write) expect(between).not.toContain(other);
      expect(src.split(write).length - 1).toBe(1);
    }
  });
});
