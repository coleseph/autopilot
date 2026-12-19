import { RuleTester } from 'eslint';
import { afterAll, describe, it } from 'vitest';
// @ts-expect-error -- plain ESM rule module without type declarations
import rule from './no-io-in-db-tx.mjs';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 2024, sourceType: 'module' } });

tester.run('no-io-in-db-tx', rule as never, {
  valid: [
    'await fetch(url); await db.withUserTx(id, async (tx) => tx.select());',
    'await withUserTx(db, id, async (tx) => { await tx.execute(q); });',
    'await withSystemTx(db, req, function (tx) { return repo.save(tx, row); });',
    'const x = () => fetch(u); await withUserTx(db, id, async (tx) => tx.query());',
  ],
  invalid: [
    {
      code: 'await withUserTx(db, id, async (tx) => { await fetch("https://example.test"); });',
      errors: [{ messageId: 'io', data: { call: 'fetch', tx: 'withUserTx' } }],
    },
    {
      code: 'await access.withSystemTx(req, async () => { https.request(opts); });',
      errors: [{ messageId: 'io', data: { call: 'https.request', tx: 'withSystemTx' } }],
    },
    {
      code: 'await withUserTx(db, id, async () => { await Promise.all([1].map(() => client.fetch(u))); });',
      errors: [{ messageId: 'io', data: { call: 'client.fetch', tx: 'withUserTx' } }],
    },
    {
      code: 'await withUserTx(db, id, async () => { await axios.post(u); });',
      errors: [{ messageId: 'io', data: { call: 'axios.post', tx: 'withUserTx' } }],
    },
  ],
});
