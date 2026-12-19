/**
 * Per-agent-type kill switch (ADR-0015). Backed by the global feature_flags definition
 * `agents.kill.<type>`: a definition whose default is true kills that agent type for everyone.
 * Per-user overrides are deliberately ignored, so no user can re-enable a killed agent, and a
 * store error reads as killed (fail closed).
 */
import type { FlagStore } from '@autopilot/config';
import type { AgentType } from './types.js';

export interface KillSwitch {
  isKilled(agentType: AgentType): Promise<boolean>;
}

export function killFlagKey(agentType: AgentType): string {
  return `agents.kill.${agentType}`;
}

export function createFlagKillSwitch(store: Pick<FlagStore, 'getDefinition'>): KillSwitch {
  return {
    async isKilled(agentType) {
      try {
        const def = await store.getDefinition(killFlagKey(agentType));
        return def?.defaultValue === true;
      } catch {
        return true;
      }
    },
  };
}
