/**
 * A connector's detail call as its own unit of work (T-821 D7, docs/design/T-821.md). The list
 * step stores a posting from its list entry and queues a `DetailRef`; a detail batch later fetches
 * by that ref and writes only the columns the detail adds. The ref holds the hiring system's own
 * ids and nothing else, because a worker builds a request from it: it is checked when it is made
 * and again when it is read back from the queue. This file imports nothing from connector.ts:
 * `ConnectorDetail`, which needs the connector's types, lives there.
 */
import { z } from 'zod';

export const DetailRefSchema = z
  .object({
    v: z.literal(1),
    /** The board's token or company id at the hiring system. */
    slug: z.string().min(1).max(200),
    /** The posting's id at the hiring system. */
    id: z.string().min(1).max(200),
  })
  .strict();
export type DetailRef = z.infer<typeof DetailRefSchema>;

/** A vendor form payload as the vendor API returned it (S0: public question text, no answers). */
export interface FormDetail {
  readonly ats: string;
  readonly json: unknown;
}

/** What a detail call can add to a posting stored from its list entry. */
export type DetailAdds = 'pay' | 'text' | 'form';

export interface DetailPay {
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly currency?: string | undefined;
}

/**
 * One posting's detail. A key is present exactly when the connector lists it in `adds`: an empty
 * `pay`, or a `text` with no description, says the detail has none, and the stored value goes.
 */
export interface PostingDetail {
  readonly pay?: DetailPay;
  readonly text?: { readonly description: string | undefined };
  /** The vendor's form payload as served, for the ATS adapter to convert. */
  readonly form?: FormDetail;
}
