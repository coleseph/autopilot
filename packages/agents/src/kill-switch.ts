/**
 * Per-agent-type kill switch (ADR-0015). Backed by the global feature_flags definition
 * `agents.kill.<type>`: a definition whose default is true kills that agent type for everyone.
 * Per-user overrides are deliberately ignored, so no user can re-enable a killed agent, and a
 * store error reads as killed (fail closed).
 */
import type { FlagStore } from '@autopilot/config';
import { anySwitchOn, type DataAccess, type GlobalSwitchKey } from '@autopilot/db';
import type { AgentType } from './types.js';

export interface KillSwitch {
  isKilled(agentType: AgentType): Promise<boolean>;
}

export function killFlagKey(agentType: AgentType): GlobalSwitchKey {
  return `agents.kill.${agentType}`;
}

/** Kills every agent type at once (T-510 CO-8). */
export const KILL_ALL_AGENTS: GlobalSwitchKey = 'agents.kill.all';

export function createFlagKillSwitch(store: Pick<FlagStore, 'getDefinition'>): KillSwitch {
  return {
    async isKilled(agentType) {
      try {
        const [all, one] = await Promise.all([
          store.getDefinition(KILL_ALL_AGENTS),
          store.getDefinition(killFlagKey(agentType)),
        ]);
        return all?.defaultValue === true || one?.defaultValue === true;
      } catch {
        return true;
      }
    },
  };
}

/**
 * The production kill switch: reads the global switches (`agents.kill.all` and the type's own)
 * from `feature_flags` inside the user's transaction. Any error reads as killed (fail closed).
 */
export function createDbKillSwitch(
  data: Pick<DataAccess, 'withUserTx'>,
  userId: string,
): KillSwitch {
  return {
    async isKilled(agentType) {
      try {
        return await data.withUserTx(userId, (tx) =>
          anySwitchOn(tx, [KILL_ALL_AGENTS, killFlagKey(agentType)]),
        );
      } catch {
        return true;
      }
    },
  };
}
