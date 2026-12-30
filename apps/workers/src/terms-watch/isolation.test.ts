/**
 * The watcher moves nothing but its own records (T-953 D5): its code never names the confirmation
 * table, the grant, or any database call but the four of the `terms_watch` scope, and it does not
 * assign to the register.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = new URL('./', import.meta.url);
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => ({ f, text: readFileSync(new URL(f, dir), 'utf8') }));

describe('terms watcher isolation (T-953)', () => {
  it('finds the watcher sources', () => {
    expect(sources.map((s) => s.f).sort()).toEqual([
      'fetcher.ts',
      'normalise.ts',
      'plan.ts',
      'run.ts',
      'targets.ts',
    ]);
  });

  it('never names a confirmation, the grant, or a staff function', () => {
    for (const { f, text } of sources)
      expect(text, f).not.toMatch(
        /submission_terms_confirmations|terms_confirmer|staff_|listActiveTermsConfirmations/u,
      );
  });

  it('writes only through the terms_watch calls (record, open a task) and reads only through two', () => {
    const imports = sources.flatMap(({ text }) =>
      [...text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*'@autopilot\/db'/gu)]
        .filter((m) => m[1] === undefined)
        .flatMap((m) =>
          (m[2] ?? '')
            .split(',')
            .map((n) => n.trim())
            .filter((n) => n !== '' && !n.startsWith('type ')),
        ),
    );
    expect(imports.sort()).toEqual([
      'termsWatchLast',
      'termsWatchOpenTask',
      'termsWatchOverdue',
      'termsWatchRecord',
    ]);
  });

  it('does not assign to or rebuild the register', () => {
    for (const { f, text } of sources)
      expect(text, f).not.toMatch(/TERMS_REGISTER\s*=|\.push\(.*TERMS_REGISTER/u);
  });
});
