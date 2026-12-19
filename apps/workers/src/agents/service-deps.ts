/**
 * Agent service wiring for the workers (T-604, T-607). The approval path (`approveAction`,
 * `executeAction`) takes its collaborators as `AgentServiceDeps`; this builds them for a deployment
 * that can send to recipients. `recipientSuppressed` is required here, not optional as it is in the
 * package: it reads the global opt-out list under every retained contact key, so an address that
 * opted out is refused at approval even if the opt-out arrived after the draft was written. With no
 * key configured it throws at startup instead of treating everyone as not suppressed.
 */
import {
  createContactSuppression,
  createOutreachRecorder,
  type AgentServiceDeps,
  type ContactKey,
  type KillSwitch,
} from '@autopilot/agents';
import type { DataAccess } from '@autopilot/db';
import type { Logger } from '@autopilot/observability';

export interface AgentWiringOptions {
  readonly db: DataAccess;
  readonly killSwitch: KillSwitch;
  /** Platform contact keys from Secrets Manager, every retained version (newest first or not). */
  readonly contactKeys: readonly ContactKey[];
  readonly logger?: Logger;
  readonly now?: () => Date;
}

export function createAgentServiceDeps(opts: AgentWiringOptions): AgentServiceDeps {
  return {
    db: opts.db,
    killSwitch: opts.killSwitch,
    recipientSuppressed: createContactSuppression(opts.contactKeys),
    ...(opts.now === undefined ? {} : { now: opts.now }),
  };
}

/** The `OutreachDeps.record` callback: the `agent.outreach.contacts_found` audit row and counts. */
export function createOutreachRecord(opts: Pick<AgentWiringOptions, 'db' | 'logger'>) {
  return createOutreachRecorder({
    db: opts.db,
    ...(opts.logger === undefined ? {} : { logger: opts.logger }),
  });
}
