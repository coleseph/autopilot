import type { JobMailGroup, JobMailItem } from '@autopilot/contracts';

/** Employers' replies to an address of ours (T-1015). Every call runs in the caller's RLS transaction. */
export interface JobMailService {
  /** `limit + 1` rows from `offset`, so that the route can tell whether a next page exists. */
  list(
    tx: unknown,
    userId: string,
    page: { limit: number; offset: number },
  ): Promise<JobMailItem[]>;
}

export type { JobMailGroup };
