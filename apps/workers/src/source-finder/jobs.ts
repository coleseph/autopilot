/** The scheduled jobs of the source finders (T-971 D3), registered only when SOURCE_FINDERS is on. */
import type { ScheduledJobName } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import type { Logger } from '@autopilot/observability';
import type { Fetcher } from '@autopilot/sources';
import type { ScheduledJobs } from '../workflows/scheduled.js';
import {
  runCommonCrawlFinder,
  runHomepageFinder,
  runPostingLinkFinder,
  type FinderRunSummary,
  type SourceFinderDeps,
} from './index.js';

export const SOURCE_FINDER_JOBS = [
  'source_finder.common_crawl',
  'source_finder.homepage',
  'source_finder.posting_link',
] as const satisfies readonly ScheduledJobName[];

export interface SourceFinderWiring {
  readonly data: DataAccess;
  readonly fetcher: Fetcher;
  readonly log: Pick<Logger, 'info'>;
}

/**
 * One line per run: which finder, why it stopped and how many new sources it proposed. Requests and
 * bytes are in the run's row. Never an address or a host name.
 */
function report(log: Pick<Logger, 'info'>): (s: FinderRunSummary) => void {
  return (s) => {
    log.info('source finder run', {
      event: 'source_finder.run',
      component: s.finder,
      outcome: s.stop,
      count: s.proposed,
    });
  };
}

export function sourceFinderJobs(w: SourceFinderWiring): ScheduledJobs {
  const deps = (signal: AbortSignal): SourceFinderDeps => ({
    data: w.data,
    fetcher: w.fetcher,
    signal,
  });
  const say = report(w.log);
  return {
    'source_finder.common_crawl': {
      run: async (signal) => {
        say(await runCommonCrawlFinder(deps(signal)));
      },
    },
    'source_finder.homepage': {
      run: async (signal) => {
        say(await runHomepageFinder(deps(signal)));
      },
    },
    'source_finder.posting_link': {
      run: async (signal) => {
        say(await runPostingLinkFinder(deps(signal)));
      },
    },
  };
}
