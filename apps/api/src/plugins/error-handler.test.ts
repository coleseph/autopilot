/** T-806 AC 3: a pool-exhaustion error from the data layer reaches the client as a 503 `unavailable`. */
import { AppError } from '@autopilot/contracts';
import { poolExhausted } from '@autopilot/db';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerErrorHandling } from './error-handler.js';

describe('pool exhaustion at the API (T-806)', () => {
  it('T-806 AC 3: answers 503 with the unavailable code and no database detail', async () => {
    const app = Fastify();
    registerErrorHandling(app);
    // A bare Fastify route: this checks the error handler, not a contract route.
    // eslint-disable-next-line no-restricted-syntax
    app.get('/busy', () => {
      throw poolExhausted();
    });
    const res = await app.inject({ method: 'GET', url: '/busy' });
    expect(res.statusCode).toBe(503);
    const body = res.json<{ error: { code: string; message: string; traceId: string } }>();
    expect(body.error.code).toBe('unavailable');
    expect(body.error.traceId).toBeTruthy();
    expect(JSON.stringify(body)).not.toMatch(/pool|connect|postgres/iu);
    expect(poolExhausted()).toBeInstanceOf(AppError);
    await app.close();
  });
});
