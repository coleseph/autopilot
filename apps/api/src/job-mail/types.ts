import type { JobMailItem, JobMailText } from '@autopilot/contracts';

/** Employers' replies to an address of ours (T-1015). */
export interface JobMailService {
  /** `limit + 1` rows from `offset`, so that the route can tell whether a next page exists. Runs in the caller's RLS transaction. */
  list(
    tx: unknown,
    userId: string,
    page: { limit: number; offset: number },
  ): Promise<JobMailItem[]>;
  /** The text of one message for its owner; 404 when there is none to open. Opens its own transaction (KMS and S3 are I/O). */
  open(userId: string, id: string): Promise<JobMailText>;
}
