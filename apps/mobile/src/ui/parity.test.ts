/**
 * T-907 acceptance criterion 1: every `packages/ui` export has a native equivalent or a written
 * reason. The export list is read from web's index file (the app cannot import that package).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ui from './index';
import { PARITY } from './parity';

const index = readFileSync(join(__dirname, '../../../../packages/ui/src/index.ts'), 'utf8');
const webExports = [...index.matchAll(/export \{([^}]*)\}/gu)]
  .flatMap((m) => (m[1] ?? '').split(','))
  .map((n) => n.trim())
  .filter((n) => n !== '' && !n.startsWith('type '));

describe('T-907 parity with packages/ui (criterion 1)', () => {
  it('lists every value export of web exactly once, and nothing web no longer has', () => {
    expect(Object.keys(PARITY).sort()).toEqual([...webExports].sort());
  });

  it('gives every "none" row a written reason', () => {
    for (const [name, row] of Object.entries(PARITY))
      if (row.kind === 'none') expect([name, (row.reason ?? '').length > 20]).toEqual([name, true]);
  });

  it('exports a native component for every row that has one', () => {
    const missing = Object.entries(PARITY)
      .filter(([, row]) => row.kind !== 'none')
      .flatMap(([name, row]) => row.exports ?? [name])
      .filter((name) => !(name in ui));
    expect(missing).toEqual([]);
  });
});
