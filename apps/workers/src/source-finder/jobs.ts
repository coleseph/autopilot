/** The scheduled jobs of the source finders and their checker (T-971 D3, D4), registered only when SOURCE_FINDERS is on. */
import type { ScheduledJobName } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import type { Logger } from '@autopilot/observability';
import type { ConnectorRegistry, Fetcher } from '@autopilot/sources';
import type { ScheduledJobs } from '../workflows/scheduled.js';
import { runSourceChecker } from './checker.js';
import { runWeeklyReport } from './report.js';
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
  'source_finder.check',
  'source_finder.weekly_report',
] as const satisfies readonly ScheduledJobName[];

export interface SourceFinderWiring {
  readonly data: DataAccess;
  readonly fetcher: Fetcher;
  /** The readers of the hiring systems, for the checker's one listing call. */
  readonly registry: ConnectorRegistry;
  readonly log: Pick<Logger, 'info' | 'warn'>;
  /** The Common Crawl index finder has a switch of its own (SOURCE_FINDER_INDEX); absent is off. */
  readonly index?: boolean | undefined;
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
    ...(w.index === true
      ? {
          'source_finder.common_crawl': {
            run: async (signal: AbortSignal) => {
              say(await runCommonCrawlFinder(deps(signal)));
            },
          },
        }
      : {}),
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
    'source_finder.check': {
      run: async (signal) => {
        const s = await runSourceChecker({
          data: w.data,
          fetcher: w.fetcher,
          registry: w.registry,
          signal,
        });
        w.log.info('source checker run', {
          event: 'source_finder.check',
          component: 'checker',
          outcome: s.released > 0 ? 'stopped' : 'done',
          count: s.accepted,
        });
      },
    },
    'source_finder.weekly_report': {
      run: async () => {
        await runWeeklyReport({ data: w.data, log: w.log });
      },
    },
  };
}
