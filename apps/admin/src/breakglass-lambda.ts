/**
 * The console's side of the break-glass broker Lambda (infra/lambda/breakglass-broker). The Lambda
 * call itself is injected (`invoke`), so this file holds only the protocol: what is sent, and a strict
 * parse of what comes back. Production wiring passes a function that calls `lambda:Invoke` with the
 * admin task role; nothing here can reach AWS by itself.
 */
import { z } from 'zod';
import {
  BreakglassCredentials,
  BreakglassRecord,
  type BreakglassBroker,
  type BrokerRefusal,
  type BrokerResult,
} from './breakglass.js';

export type BrokerInvoke = (payload: Record<string, unknown>) => Promise<unknown>;

const REFUSALS: readonly BrokerRefusal[] = [
  'not_found',
  'self_approval',
  'not_pending',
  'expired',
  'not_approved',
  'not_requester',
  'already_issued',
];

const envelope = <T extends z.ZodType>(value: T) =>
  z.union([
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), reason: z.string() }),
  ]);

/** A refusal the console does not know is treated as `not_found`, so it never invents a success. */
function toResult<T>(
  parsed: z.ZodSafeParseResult<{ ok: true; value: T } | { ok: false; reason: string }>,
): BrokerResult<T> {
  if (!parsed.success) throw new Error('break-glass broker returned an unexpected response');
  const r = parsed.data;
  if (r.ok) return { ok: true, value: r.value };
  const known = REFUSALS.find((x) => x === r.reason);
  return { ok: false, reason: known ?? 'not_found' };
}

export function createLambdaBroker(invoke: BrokerInvoke): BreakglassBroker {
  return {
    async create(record) {
      const out = envelope(z.null()).safeParse(await invoke({ op: 'create', record }));
      if (!out.success || !out.data.ok) throw new Error('break-glass request was not stored');
    },
    async list() {
      const out = envelope(z.array(BreakglassRecord)).safeParse(await invoke({ op: 'list' }));
      if (!out.success || !out.data.ok) throw new Error('break-glass list failed');
      return out.data.value;
    },
    async get(id) {
      const out = envelope(BreakglassRecord).safeParse(await invoke({ op: 'get', id }));
      if (!out.success) throw new Error('break-glass broker returned an unexpected response');
      return out.data.ok ? out.data.value : null;
    },
    async approve(id, approverId) {
      return toResult(
        envelope(BreakglassRecord).safeParse(await invoke({ op: 'approve', id, approverId })),
      );
    },
    async issue(id, requesterId) {
      return toResult(
        envelope(BreakglassCredentials).safeParse(await invoke({ op: 'issue', id, requesterId })),
      );
    },
  };
}
