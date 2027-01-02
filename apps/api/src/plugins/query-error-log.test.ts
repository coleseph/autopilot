import { serializeError } from '@autopilot/observability';
import { DrizzleQueryError } from 'drizzle-orm';
import { expect, it } from 'vitest';

// Pins the library's own message shape: if an upgrade moves the bound values, this fails.
it('T-105: a failed Drizzle query is logged without its bound values', () => {
  const err = new DrizzleQueryError(
    'insert into offers values ($1, $2)',
    ['Plantedco', 187654],
    Object.assign(new Error('bad "Plantedco"'), { code: '22008' }),
  );
  expect(err.message).toContain('Plantedco');
  const logged = JSON.stringify(serializeError(err, { env: 'prod' }));
  expect(logged).toContain('insert into offers');
  expect(logged).toContain('22008');
  expect(logged).not.toMatch(/Plantedco|187654/);
});
