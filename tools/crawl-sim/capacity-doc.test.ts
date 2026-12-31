import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REHEARSAL_BEGIN, REHEARSAL_END, withRehearsal } from './capacity-doc.js';
import { judge } from './gates.js';
import type { RunRecord } from './record.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
const run = (name: string): RunRecord =>
  JSON.parse(read(`tools/crawl-sim/runs/${name}`)) as RunRecord;
const recorded = { full: run('recorded.json'), week: run('recorded-week.json') };

describe('T-832 the capacity document comes from the last recorded rehearsal', () => {
  it('T-832 AC 4: writes the recorded run between the markers and leaves the rest alone', () => {
    const doc = `# Title\n\nBefore.\n\n${REHEARSAL_BEGIN}\n\nold figures\n\n${REHEARSAL_END}\n\nAfter.\n`;
    const next = withRehearsal(doc, recorded);
    expect(next.startsWith(`# Title\n\nBefore.\n\n${REHEARSAL_BEGIN}\n\n### Full size`)).toBe(true);
    expect(next.endsWith(`\n\n${REHEARSAL_END}\n\nAfter.\n`)).toBe(true);
    expect(next).not.toContain('old figures');
    for (const verdict of judge(recorded.week)) expect(next).toContain(verdict.name);
    expect(withRehearsal(next, recorded)).toBe(next);
  });

  it('T-832 AC 4: refuses a document without the markers', () => {
    expect(() => withRehearsal('# Title\n', recorded)).toThrow(/markers missing/);
    expect(() => withRehearsal(`${REHEARSAL_END}\n${REHEARSAL_BEGIN}`, recorded)).toThrow(
      /markers missing/,
    );
  });

  it('T-832 AC 4: docs/runbooks/capacity.md shows the two runs that are recorded, and both passed every gate', () => {
    // `pnpm gen:capacity:check` compares the whole document; this pins the size lines.
    const doc = read('docs/runbooks/capacity.md');
    for (const record of [recorded.full, recorded.week]) {
      const boards = record.days.at(-1)?.freshness.reduce((n, f) => n + f.boards, 0) ?? 0;
      expect(doc).toContain(
        `Recorded run: ${boards.toLocaleString('en-US')} boards, ${String(record.days.length)} simulated days`,
      );
      expect(judge(record).filter((v) => v.gate && !v.pass)).toEqual([]);
    }
    expect(recorded.full.boards).toBe(10_000);
    expect(recorded.week.days.length).toBeGreaterThanOrEqual(8);
  });
});
