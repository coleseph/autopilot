import { parser as tsParser } from 'typescript-eslint';
import { RuleTester } from 'eslint';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import rule, { TX_ENTRIES } from './no-concurrent-tx-queries.mjs';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 2024, sourceType: 'module' },
});

const bad = (code: string, name = 'tx', fn = 'all') => ({
  code,
  errors: [{ messageId: 'concurrent', data: { fn, name } }],
});

tester.run('no-concurrent-tx-queries (T-807 AC 2)', rule, {
  valid: [
    // Sequential awaits on one transaction.
    'async function f(tx) { const a = await tx.select(); const b = await tx.select(); return [a, b]; }',
    // Separate transactions, each with its own client.
    'await Promise.all([withUserTx(db, a, (tx) => q(tx)), withUserTx(db, b, (tx) => q(tx))]);',
    'await Promise.all([withUserTx(db, a, async (tx) => q(tx)), other.run()]);',
    // One transaction call next to work that does not use it.
    'async function f(tx) { await Promise.all([tx.select(), fetchThing()]); }',
    // Unrelated Promise.all.
    'await Promise.all(items.map((i) => save(i)));',
    // A map callback that opens its own transaction.
    'async function f(db, ids) { await Promise.all(ids.map((id) => withUserTx(db, id, (tx) => q(tx)))); }',
    // Not analysable: an identifier argument.
    'async function f(tx) { const jobs = [tx.a(), tx.b()]; await Promise.all(jobs); }',
    // Known limit: an aliased transaction is not tracked.
    'async function f(tx) { const t = tx; await Promise.all([t.a(), t.b()]); }',
    // Promise.resolve is not one of the combinators.
    'async function f(tx) { await Promise.resolve([tx.a(), tx.b()]); }',
  ],
  invalid: [
    bad(
      'await withGlobalReadTx(db, async (conn) => { await Promise.all([a(conn), b(conn)]); });',
      'conn',
    ),
    bad('async function f(tx) { await Promise.all([tx.select(), tx.select()]); }'),
    bad(
      'async function f(trx) { await Promise.allSettled([trx.a(), q(trx)]); }',
      'trx',
      'allSettled',
    ),
    bad('async function f(tx) { await Promise.race([list(db(tx)), load(db(tx))]); }', 'tx', 'race'),
    bad('async function f(t: Tx) { await Promise.all([a(t), b(t)]); }', 't'),
    bad(
      'await withUserTx(db, id, async (conn) => { await Promise.all([q1(conn), q2(conn)]); });',
      'conn',
    ),
    bad('async function f(tx, ids) { await Promise.all(ids.map((id) => tx.get(id))); }'),
    bad('async function f(tx, qs) { await Promise.all([...qs.map((q) => tx.run(q))]); }'),
  ],
});

describe('TX_ENTRIES stays in step with the db package', () => {
  it('lists every with*Tx function packages/db/src exports', () => {
    const dir = fileURLToPath(new URL('../../packages/db/src/', import.meta.url));
    const exported = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.includes('.test.'))) {
      const text = readFileSync(`${dir}${f}`, 'utf8');
      for (const m of text.matchAll(/export (?:async )?function (with\w+Tx)\b/gu)) {
        exported.add(m[1] ?? '');
      }
    }
    expect(exported.size).toBeGreaterThanOrEqual(7);
    expect([...exported].filter((n) => !TX_ENTRIES.has(n))).toEqual([]);
  });
});
