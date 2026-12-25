import type { CallFailure, ClientOptions } from '@autopilot/contracts';
import { fail, ok, reasonOf, type Outcome } from './outcome.js';
import type { StepUpGrant } from './step-up.js';
import { newTraceparent } from './trace.js';
import type { Transport } from './transport.js';

/** Header names compare case-insensitively; drop any `traceparent` the transport tried to set. */
function withoutTraceparent(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== 'traceparent') out[k] = v;
  return out;
}

/**
 * Runs one typed call through a transport (T-904 section 4.1): preflight, a traceparent that a
 * transport cannot overwrite, then the call, with every failure mapped to a closed reason.
 */
export async function run<T>(
  t: Transport,
  fn: (opts: ClientOptions) => Promise<T>,
  grant?: StepUpGrant,
): Promise<Outcome<T>> {
  try {
    const refused = t.preflight(grant);
    if (refused !== null) return fail(refused);
    const traceparent = newTraceparent((n) => t.randomBytes(n), t.traceId?.());
    const opts = await t.options(grant);
    const ownAuth = opts.getAuth;
    const traceId = traceparent.split('-')[1] ?? '';
    const report = t.onCallFailed?.bind(t);
    return ok(
      await fn({
        ...opts,
        ...(report === undefined
          ? {}
          : {
              onCallFailed: (f: CallFailure) => {
                report({ ...f, traceId });
              },
            }),
        getAuth: async () => ({
          ...withoutTraceparent((await ownAuth?.()) ?? {}),
          traceparent,
        }),
      }),
    );
  } catch (err) {
    return fail(reasonOf(err));
  }
}
