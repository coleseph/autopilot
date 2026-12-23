import { describe, expect, it } from 'vitest';
import { AppError } from '@autopilot/contracts';
import { createDocumentsService } from '../src/applications/documents';
import type { DocumentsDeps } from '../src/applications/documents';
import { as, R1, testApp, USER_A } from './helpers';

describe('applications.resumeFile limits (T-704)', () => {
  it('uses the render rate class: the 11th request in a minute is 429', async () => {
    const app = await testApp();
    const url = `/v1/applications/${R1}/review/resume?format=pdf`;
    for (let i = 0; i < 10; i++)
      expect((await app.inject({ url, headers: as(USER_A) })).statusCode).toBe(200);
    const limited = await app.inject({ url, headers: as(USER_A) });
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ error: { code: string } }>().error.code).toBe('rate_limited');
  });

  it('caps requests in flight per process; the third concurrent one is refused with 429', async () => {
    const gates: (() => void)[] = [];
    const deps = {
      // Held at the first await, so the first two stay in flight.
      keyring: {
        get: () =>
          new Promise<never>((_resolve, reject) => {
            gates.push(() => {
              reject(new Error('released'));
            });
          }),
      },
      db: {},
      store: {},
    } as unknown as DocumentsDeps;
    const svc = createDocumentsService(deps);
    const first = svc.resumeFile(USER_A, R1, 'pdf');
    const second = svc.resumeFile(USER_A, R1, 'docx');
    const third = svc.resumeFile(USER_A, R1, 'pdf');
    await expect(third).rejects.toBeInstanceOf(AppError);
    await expect(third).rejects.toMatchObject({ code: 'rate_limited' });
    for (const open of gates) open();
    await expect(first).rejects.toThrow('released');
    await expect(second).rejects.toThrow('released');
    // Slots are returned after a failure, so the next request runs.
    const fourth = svc.resumeFile(USER_A, R1, 'pdf');
    expect(gates).toHaveLength(3);
    gates[2]?.();
    await expect(fourth).rejects.toThrow('released');
  });
});
