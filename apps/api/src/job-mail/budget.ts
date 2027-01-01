/**
 * How often a person may open the text of a reply (T-1015). A person reads a few a day; the cap keeps a
 * stolen session from reading them all. The counter is in the shared store and fails closed (ADR-0027):
 * a store failure refuses, and nothing is decrypted. Refused openings count too, so retrying does not help.
 */
import { AppError } from '@autopilot/contracts';
import type { KvStore } from '@autopilot/kv';

export const JOB_MAIL_OPENS_PER_HOUR = 120;
const WINDOW_MS = 60 * 60 * 1000;

export function createJobMailOpenBudget(kv: KvStore) {
  return {
    async take(userId: string): Promise<void> {
      const { count } = await kv.hit(`job-mail:open:${userId}`, WINDOW_MS);
      if (count > JOB_MAIL_OPENS_PER_HOUR)
        throw new AppError('rate_limited', 'Too many messages opened; try again later', [
          { path: 'open', code: 'hourly_limit' },
        ]);
    },
  };
}
