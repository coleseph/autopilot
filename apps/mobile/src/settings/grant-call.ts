import { run, type Call, type StepUpGrant, type Transport } from '@autopilot/app-client';

/**
 * A call that carries a step-up grant for this one request (T-913). The data layer's own `call`
 * cannot carry one, so a resumed action runs straight through the transport.
 */
export const callWithGrant =
  (transport: Transport, grant: StepUpGrant): Call =>
  (fn) =>
    run(transport, fn, grant);
