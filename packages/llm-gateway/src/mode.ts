/**
 * Gateway modes (AC 3). Replay is the default everywhere. Live and record need an explicit
 * opt-in (`LLM_ALLOW_LIVE=1`) and are refused whenever `CI` is set, so CI can never spend money
 * or reach the provider.
 */
import { LlmGatewayError } from './errors.js';

export type GatewayMode = 'replay' | 'record' | 'live';

export interface ModeEnv {
  readonly LLM_MODE?: string | undefined;
  readonly LLM_ALLOW_LIVE?: string | undefined;
  readonly CI?: string | undefined;
}

export function resolveMode(env: ModeEnv): GatewayMode {
  const requested = env.LLM_MODE ?? 'replay';
  if (requested === 'replay') return 'replay';
  if (requested !== 'live' && requested !== 'record') {
    throw new LlmGatewayError('live_not_allowed', `unknown LLM_MODE ${requested}`);
  }
  if (env.CI !== undefined && env.CI !== '' && env.CI !== 'false') {
    throw new LlmGatewayError('live_not_allowed', `LLM_MODE=${requested} is never allowed in CI`);
  }
  if (env.LLM_ALLOW_LIVE !== '1') {
    throw new LlmGatewayError('live_not_allowed', `LLM_MODE=${requested} needs LLM_ALLOW_LIVE=1`);
  }
  return requested;
}
