/**
 * The consent port the replay harness hands the gateway (T-924). Eval cases are synthetic and are
 * answered from recordings, so no real user's data reaches a model and there is no user whose
 * consent could be missing. Production code never uses this: the workers wire `createDbConsent`.
 */
import type { ConsentPort } from '@autopilot/llm-gateway';

export const syntheticDataConsent: ConsentPort = {
  isGranted: () => Promise.resolve(true),
};
