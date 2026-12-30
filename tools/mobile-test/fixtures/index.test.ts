/** The fixture index finds every fixture file by itself (so no shared line to conflict on). */
import { describe, expect, it } from 'vitest';
import { ALL_SCENARIOS, fixtureFiles } from './index.js';

describe('fixtures/index', () => {
  it('lists every fixture file and leaves out the index, the builders and tests', () => {
    const files = fixtureFiles();
    expect(files).toContain('insights.ts');
    expect(files).toContain('experience.ts');
    expect(files).not.toContain('index.ts');
    expect(files).not.toContain('build.ts');
    expect(files.some((f) => f.endsWith('.test.ts'))).toBe(false);
  });

  it('gathers each fixture file’s scenarios, each name once', () => {
    const names = ALL_SCENARIOS.map((s) => s.name);
    expect(names).toContain('insights.basic');
    expect(names).toContain('experience.basic');
    expect(new Set(names).size).toBe(names.length);
  });

  it('every fixture file exports at least one *_SCENARIOS list', async () => {
    for (const f of fixtureFiles()) {
      const m = (await import(`./${f.replace(/\.ts$/u, '.js')}`)) as Record<string, unknown>;
      expect(
        Object.keys(m).some((k) => k.endsWith('_SCENARIOS')),
        f,
      ).toBe(true);
    }
  });
});
