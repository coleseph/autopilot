/**
 * The source finder's weekly report (T-971 D6). On Mondays it counts the week that just ended,
 * stores the figures, writes them to the ops log (one line per finder and outcome, numbers only),
 * and raises a ticket when a finder keeps finding bad sources: more than half of the boards it
 * added in the last 90 days are retired or failing, two weeks in a row.
 */
import {
  computeWeeklyFigures,
  lastFullWeekStart,
  saveWeeklyFigures,
  weeklyFiguresOf,
  type DataAccess,
  type Tx,
  type WeeklyFigures,
} from '@autopilot/db';
import { currentOrigin, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';

/** A finder's rules are finding bad sources above this share of dead boards (D6). */
export const DEAD_SHARE_ALARM = 0.5;
/** Fewer accepted boards than this prove nothing either way. */
export const DEAD_SHARE_MIN_BOARDS = 10;

export interface WeeklyReportDeps {
  readonly data: DataAccess;
  readonly log: Pick<Logger, 'info' | 'warn'>;
  /** Tests pass a fixed time. */
  readonly now?: () => Date;
}

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

/** The share of a finder's boards that are dead, or null when it has too few to judge. */
export function deadShare(figures: WeeklyFigures, finder: string): number | null {
  const d = figures.dead[finder];
  if (d === undefined || d.accepted < DEAD_SHARE_MIN_BOARDS) return null;
  return d.dead / d.accepted;
}

/** The finders whose dead share is over the line in both weeks (D6's ticket rule). */
export function deadShareAlarms(
  thisWeek: WeeklyFigures,
  lastWeek: WeeklyFigures | null,
): { finder: string; ratio: number }[] {
  if (lastWeek === null) return [];
  return Object.keys(thisWeek.dead)
    .sort()
    .flatMap((finder) => {
      const now = deadShare(thisWeek, finder);
      const before = deadShare(lastWeek, finder);
      if (now === null || before === null) return [];
      return now > DEAD_SHARE_ALARM && before > DEAD_SHARE_ALARM ? [{ finder, ratio: now }] : [];
    });
}

function logFigures(log: WeeklyReportDeps['log'], f: WeeklyFigures): void {
  const line = (component: string, outcome: string, count: number, ratio?: number): void => {
    log.info('source finder weekly figure', {
      event: METRIC_EVENTS.sourceFinderWeekly,
      component,
      outcome,
      count,
      ...(ratio === undefined ? {} : { ratio }),
    });
  };
  for (const [finder, n] of Object.entries(f.added)) line(finder, 'added', n);
  for (const [finder, reasons] of Object.entries(f.rejected)) {
    for (const [reason, n] of Object.entries(reasons)) line(finder, `rejected:${reason}`, n);
  }
  line('all', 'duplicate', f.duplicates);
  line('all', 'moved', f.moved);
  for (const [finder, d] of Object.entries(f.dead)) {
    line(finder, 'dead', d.dead, d.accepted === 0 ? 0 : d.dead / d.accepted);
  }
  for (const [finder, b] of Object.entries(f.budget)) line(finder, 'requests', b.requests);
}

export async function runWeeklyReport(deps: WeeklyReportDeps): Promise<WeeklyFigures> {
  const week = lastFullWeekStart(deps.now?.() ?? new Date());
  const { figures, before } = await sys(
    deps.data,
    'compute the source finder report',
    async (tx) => {
      const computed = await computeWeeklyFigures(tx, week);
      await saveWeeklyFigures(tx, computed);
      return {
        figures: computed,
        before: await weeklyFiguresOf(tx, new Date(week.getTime() - 7 * 86_400_000)),
      };
    },
  );
  logFigures(deps.log, figures);
  for (const alarm of deadShareAlarms(figures, before)) {
    deps.log.warn('a source finder keeps finding dead sources', {
      event: METRIC_EVENTS.sourceFinderDeadShare,
      component: alarm.finder,
      ratio: alarm.ratio,
    });
  }
  return figures;
}
