/**
 * T-953 AC 4: the database refuses a terms page on any host but the register's. The SQL list and
 * TERMS_WATCH_HOSTS are one list: a register edit that adds a host fails here until the next migration
 * carries it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TERMS_WATCH_HOSTS } from './targets.js';

const dir = new URL('../../../../packages/db/migrations/', import.meta.url);

function latestHostList(): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let found: string[] = [];
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    const m = /FUNCTION terms_watch_host_ok[\s\S]*?ARRAY\[([^\]]*)\]/u.exec(text);
    if (m?.[1] !== undefined)
      found = [...m[1].matchAll(/'([^']+)'/gu)].map((x) => x[1] ?? '').sort();
  }
  return found;
}

describe('terms watch host list (T-953 AC 4)', () => {
  it('T-953 AC 4: the SQL host list is the register hosts, exactly', () => {
    expect(latestHostList()).toEqual([...TERMS_WATCH_HOSTS].sort());
  });
});
