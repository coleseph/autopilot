/** POST /v1/jobs/:jobId/report (CO-16 part 1): validation, ownership and the service call. */
import { describe, expect, it } from 'vitest';
import type { QueueService } from '../src/queue/types';
import { as, fakeQueue, R1, R2, testApp, USER_A, USER_B } from './helpers';

const post = (
  app: Awaited<ReturnType<typeof testApp>>,
  user: string,
  jobId: string,
  body: unknown,
) =>
  app.inject({
    method: 'POST',
    url: `/v1/jobs/${jobId}/report`,
    headers: as(user),
    payload: body as object,
  });

describe('postings.report', () => {
  it('reports once with a closed reason and an optional note, and returns created', async () => {
    const seen: unknown[] = [];
    const queue: QueueService = {
      ...fakeQueue,
      reportPosting: (_tx, userId, jobId, report) => {
        seen.push({ userId, jobId, report });
        return Promise.resolve({ created: seen.length === 1 });
      },
    };
    const app = await testApp({ queue });
    const first = await post(app, USER_A, R1, { reason: 'scam', note: ' asked for a fee ' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ jobId: R1, reported: true, created: true });
    const again = await post(app, USER_A, R1, { reason: 'other' });
    expect(again.json()).toEqual({ jobId: R1, reported: true, created: false });
    expect(seen[0]).toEqual({
      userId: USER_A,
      jobId: R1,
      report: { reason: 'scam', note: 'asked for a fee' },
    });
  });

  it('refuses an unknown reason, an over-long or empty note and extra fields', async () => {
    const app = await testApp();
    for (const body of [
      { reason: 'spam' },
      { reason: 'scam', note: 'x'.repeat(501) },
      { reason: 'scam', note: '   ' },
      { reason: 'scam', extra: 1 },
      {},
    ]) {
      const res = await post(app, USER_A, R1, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await post(app, USER_A, R1, { reason: 'scam', note: 'x'.repeat(500) })).statusCode,
    ).toBe(200);
  });

  it("is a 404 for a posting the user has never seen (another user's job)", async () => {
    const app = await testApp();
    expect((await post(app, USER_B, R1, { reason: 'scam' })).statusCode).toBe(404);
    expect((await post(app, USER_A, R2, { reason: 'scam' })).statusCode).toBe(404);
  });

  it('is rate limited per user', async () => {
    const app = await testApp();
    let limited = 0;
    for (let i = 0; i < 25; i++) {
      const res = await post(app, USER_A, R1, { reason: 'other' });
      if (res.statusCode === 429) limited++;
    }
    expect(limited).toBe(5);
  });
});
