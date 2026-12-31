import { AppError } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { createJobSearchService } from './service.js';

const KEYS = { cursor: Buffer.alloc(32, 1), filter: Buffer.alloc(32, 2) };

describe('job search service checks that need no database', () => {
  it('counts refuse a radius without a place before touching anything', async () => {
    const svc = createJobSearchService(KEYS);
    const caller = { userId: 'u', tx: {} as never };
    const err = await svc.counts({ radiusKm: 25 }, caller).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('invalid_request');
  });
});
