/**
 * Reads one queued posting detail (T-821 D6, D7): the fetch by ref, and the same per-posting care
 * the list step takes (T-822), so one bad detail costs that posting its pay or text and never the
 * batch. An answer that arrived but cannot be read is `unreadable`; a 404 or 410 is `gone`. Anything else
 * (the network, the host budget, an abort, a bot check or a robots refusal) is thrown to the
 * caller, which releases the batch: nothing is retried here, with other headers or otherwise.
 */
import { z } from 'zod';
import type { DiscoveryClient, FormDetail, SourceConnector } from './connector.js';
import { DetailRefSchema, type DetailPay } from './detail.js';
import { DESCRIPTION_MAX, payCeiling } from './posting-repair.js';

export type DetailRead =
  | {
      readonly kind: 'read';
      /** Present exactly for the columns the connector's detail adds. */
      readonly columns: {
        readonly pay?: DetailPay;
        readonly text?: { readonly description: string | undefined };
      };
      readonly form?: FormDetail;
      /** The pay figure could not be believed and was dropped. */
      readonly payDropped: boolean;
    }
  | { readonly kind: 'gone' }
  | { readonly kind: 'unreadable' };

const UNREADABLE_CODES = new Set(['bad_json', 'not_json']);

/** A detail answer that arrived but has a shape or a body we cannot read. */
export function detailUnreadable(err: unknown): boolean {
  if (err instanceof z.ZodError) return true;
  if (!(err instanceof Error) || err.name !== 'ConnectorError') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && UNREADABLE_CODES.has(code);
}

/** The pay range if it can be believed (T-822's rule), else none. */
function sanePay(pay: DetailPay): DetailPay | null {
  const round = (v: number | undefined): number | undefined =>
    v === undefined || !Number.isFinite(v) ? v : Math.round(v);
  const min = round(pay.min);
  const max = round(pay.max);
  const ceiling = payCeiling(pay.currency);
  const ok = (v: number | undefined): boolean =>
    v === undefined || (Number.isInteger(v) && v >= 0 && v <= ceiling);
  if (!ok(min) || !ok(max)) return null;
  if (min !== undefined && max !== undefined && min > max) return null;
  if (pay.currency !== undefined && !/^[A-Z]{3}$/u.test(pay.currency)) return null;
  return { min, max, currency: pay.currency };
}

export async function readPostingDetail(
  connector: SourceConnector,
  ref: unknown,
  client: DiscoveryClient,
  signal?: AbortSignal,
): Promise<DetailRead> {
  const detail = connector.detail;
  // The ref was checked when it was queued; it is checked again before a request is built from it.
  const parsed = DetailRefSchema.safeParse(ref);
  if (detail === undefined || !parsed.success) return { kind: 'unreadable' };
  let got: Awaited<ReturnType<typeof detail.fetch>>;
  try {
    got = await detail.fetch(parsed.data, client, signal);
  } catch (err) {
    if (!detailUnreadable(err)) throw err;
    return { kind: 'unreadable' };
  }
  if (got === 'gone') return { kind: 'gone' };
  const pay = got.pay === undefined ? undefined : sanePay(got.pay);
  const text = got.text?.description;
  return {
    kind: 'read',
    columns: {
      ...(pay === undefined ? {} : { pay: pay ?? {} }),
      ...(got.text === undefined
        ? {}
        : {
            text: { description: text === undefined ? undefined : text.slice(0, DESCRIPTION_MAX) },
          }),
    },
    ...(got.form === undefined ? {} : { form: got.form }),
    payDropped: pay === null,
  };
}
