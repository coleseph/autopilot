/**
 * The runner's only server contact (T-409 section 6): three POSTs to the attempt API, each with
 * `Authorization: Attempt <token>`. Responses are Zod-validated; the token is held here and
 * nowhere else, and is never logged or put in an error message.
 */
import {
  AutoBundle,
  AutoAttemptResultBody,
  AutoSubmitIntentBody,
  AUTO_INTENT_REFUSALS,
  type AutoCheckClass,
} from '@autopilot/contracts';
import { z } from 'zod';

const Intent = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(true), policyVersion: z.string().max(40) }),
  z.object({ allowed: z.literal(false), reason: z.enum(AUTO_INTENT_REFUSALS) }),
]);
export type IntentDecision = z.infer<typeof Intent>;

export interface AttemptApi {
  bundle(): Promise<AutoBundle>;
  /** `checkClass`: the kind of check on the page the click is asked for (T-1022). */
  submitIntent(checkClass: AutoCheckClass): Promise<IntentDecision>;
  result(body: AutoAttemptResultBody): Promise<void>;
}

export class AttemptApiError extends Error {
  constructor(
    readonly route: string,
    readonly status: number,
  ) {
    super(`attempt API ${route} answered ${String(status)}`);
    this.name = 'AttemptApiError';
  }
}

export function createAttemptApi(opts: {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
}): AttemptApi {
  const f = opts.fetch ?? fetch;
  let base = opts.baseUrl;
  while (base.endsWith('/')) base = base.slice(0, -1);
  async function post(route: string, body: unknown): Promise<unknown> {
    const res = await f(`${base}/v1/internal/auto-attempt/${route}`, {
      method: 'POST',
      headers: { authorization: `Attempt ${opts.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      redirect: 'error',
    });
    if (!res.ok) throw new AttemptApiError(route, res.status);
    return res.json();
  }
  return {
    bundle: async () => AutoBundle.parse(await post('bundle', {})),
    submitIntent: async (checkClass) =>
      Intent.parse(await post('submit-intent', AutoSubmitIntentBody.parse({ checkClass }))),
    result: async (body) => {
      await post('result', AutoAttemptResultBody.parse(body));
    },
  };
}
