import { z } from 'zod';
import { defineContract } from '../route';

export const healthLive = defineContract({
  id: 'health.live',
  method: 'GET',
  path: '/healthz',
  response: z.object({ status: z.literal('ok') }),
  auth: { kind: 'public' },
  rateLimit: 'none',
});

export const healthReady = defineContract({
  id: 'health.ready',
  method: 'GET',
  path: '/readyz',
  response: z.object({
    status: z.enum(['ok', 'not_ready']),
    checks: z.record(z.string(), z.enum(['ok', 'fail'])),
  }),
  auth: { kind: 'public' },
  rateLimit: 'none',
});
