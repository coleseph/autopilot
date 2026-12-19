/** T-210 export archive format: a standard ZIP that `unzip` reads back byte for byte. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildZip, ZipLimitError } from './zip.js';

const hasUnzip = (() => {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const enc = (s: string) => new TextEncoder().encode(s);

describe('buildZip', () => {
  it.skipIf(!hasUnzip)('round-trips through unzip, with UTF-8 content and an empty file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-'));
    try {
      const entries = [
        { name: 'manifest.json', data: enc('{"a":1}') },
        { name: 'tables/answers.json', data: enc('[{"value":"Café ✓"}]') },
        { name: 'tables/empty.json', data: new Uint8Array() },
      ];
      writeFileSync(join(dir, 'a.zip'), buildZip(entries));
      execFileSync('unzip', ['-qt', 'a.zip'], { cwd: dir });
      execFileSync('unzip', ['-q', 'a.zip', '-d', 'out'], { cwd: dir });
      for (const e of entries)
        expect(new Uint8Array(readFileSync(join(dir, 'out', e.name)))).toEqual(e.data);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is deterministic for the same entries', () => {
    const entries = [{ name: 'x.json', data: enc('1') }];
    expect(buildZip(entries)).toEqual(buildZip(entries));
  });

  it.each(['../evil', '/abs', 'a/../b', 'a/./b', 'sp ace', '', 'tables\\x'])(
    'refuses the entry name %j',
    (name) => {
      expect(() => buildZip([{ name, data: enc('x') }])).toThrow(ZipLimitError);
    },
  );

  it('refuses duplicate names', () => {
    expect(() =>
      buildZip([
        { name: 'a', data: enc('1') },
        { name: 'a', data: enc('2') },
      ]),
    ).toThrow('duplicate');
  });
});
