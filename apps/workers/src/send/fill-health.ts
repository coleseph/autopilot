/**
 * The `send.fill_health` scheduled job (T-754 D16, docs/design/T-754.md; W2's build condition 6).
 * Every ten minutes, for each system where we fill and the person sends: read the counts under
 * system scope `send_health`, ask the pure rule `decideFillHealth`, and close the switch to
 * `nobody` in the same transaction when the rule says so. The close is audited with actor
 * `system:fill_monitor` and logged for the `fill-switch-closed` alarm. Nothing here opens or widens
 * a switch, and a switch it closed stays closed until staff reopen it.
 *
 * Each system runs in its own transaction, so one failing system does not stop the others. A
 * failure throws at the end, so the scheduler records the run as failed and the stale-job alarm
 * fires. The counts hold no person, no application and nothing from a page.
 */
import { decideFillHealth, PERSON_SENDS_SYSTEMS, type PersonSendsSystem } from '@autopilot/core';
import { closeFillSwitch, fillHealth, FILL_MONITOR_ACTOR, type DataAccess } from '@autopilot/db';
import { currentOrigin, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';

export interface FillHealthDeps {
  readonly data: DataAccess;
  readonly log: Logger;
}

type FillHealthOutcome = 'keep' | 'close' | 'failed';
export type FillHealthSummary = Readonly<Record<PersonSendsSystem, FillHealthOutcome>>;

async function oneSystem(deps: FillHealthDeps, system: PersonSendsSystem) {
  const origin = currentOrigin();
  return deps.data.withSystemTx(
    { scope: 'send_health', reason: 'watch fill switches', trace: origin },
    async (tx) => {
      const counts = await fillHealth(tx, system);
      if (counts === null) return { outcome: 'keep' as const, reason: null };
      const health = decideFillHealth(counts);
      if (health.decision === 'invalid_counts') throw new Error('fill health counts did not parse');
      if (health.decision === 'keep') return { outcome: 'keep' as const, reason: null };
      await closeFillSwitch(tx, {
        system,
        reason: health.reason,
        actor: FILL_MONITOR_ACTOR,
        traceId: origin.traceId,
      });
      return { outcome: 'close' as const, reason: health.reason };
    },
  );
}

export async function runFillHealth(deps: FillHealthDeps): Promise<FillHealthSummary> {
  const summary: Partial<Record<PersonSendsSystem, FillHealthOutcome>> = {};
  for (const system of PERSON_SENDS_SYSTEMS) {
    try {
      const { outcome, reason } = await oneSystem(deps, system);
      summary[system] = outcome;
      if (outcome === 'close')
        // The allow-listed log fields: the route is the system's name, the outcome is why it closed.
        deps.log.warn('fill switch closed by the monitor', {
          event: METRIC_EVENTS.fillSwitchClosed,
          route: `fill:${system}`,
          outcome: reason,
        });
    } catch (err) {
      summary[system] = 'failed';
      deps.log.error('fill health failed', {
        event: 'send.fill_health',
        route: `fill:${system}`,
        err,
      });
    }
  }
  const failed = Object.values(summary).filter((o) => o === 'failed').length;
  if (failed > 0) throw new Error(`fill health failed for ${String(failed)} system(s)`);
  return summary as FillHealthSummary;
}
