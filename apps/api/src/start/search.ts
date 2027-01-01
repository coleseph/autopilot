import type { StartCounts, StartFacts, StartJob } from '@autopilot/contracts';
import type { CountPermit, JobsPermit } from './meter';

/** The counts of T-864's picker, and the ids of up to five jobs that fit, best first. */
export interface StartSearchResult extends StartCounts {
  readonly sample: readonly string[];
}

/**
 * The job database as a visitor may ask it (T-865 implements it). It gets the facts and nothing about
 * the visitor. Both calls take a permit first, which only the meter can make.
 */
export interface StartSearch {
  count(permit: CountPermit, facts: StartFacts): Promise<StartSearchResult>;
  /** The jobs of the permit and no others. */
  jobs(permit: JobsPermit): Promise<readonly StartJob[]>;
}
