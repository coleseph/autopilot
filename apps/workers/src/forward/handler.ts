/**
 * One word of SES's about a forward, applied (T-1016 section 4). The owner is found through the one
 * function that may say whose a row is; everything after that runs as that person, under RLS.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import {
  clearForwardedObject,
  countRefusal,
  failForwardTry,
  findMailObjects,
  holdForVirus,
  markDelivered,
  readForwardRow,
  saveForwardRow,
  type DataAccess,
} from '@autopilot/db';
import { applyEvent, retryAfterMinutes } from '@autopilot/inbox';
import { readSesEvent } from './ses-events.js';

export interface HandlerDeps {
  readonly data: Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
  readonly deleteObject: (key: string) => Promise<void>;
  readonly now: () => Date;
  readonly trace: () => TraceOrigin;
}

export type Handled = 'unreadable' | 'gone' | 'applied';

export async function handleSesEvent(deps: HandlerDeps, body: string): Promise<Handled> {
  const read = readSesEvent(body, deps.now());
  if (read === null) return 'unreadable';
  const owner = await deps.data.withSystemTx(
    {
      scope: 'mail_forward',
      reason: 'whose forward an event is about',
      trace: deps.trace(),
    },
    async (tx) => {
      const res = await tx.execute<{ owner: string | null }>(
        sql`SELECT app_mail_forward_owner(${read.messageId}::uuid) AS owner`,
      );
      return res.rows[0]?.owner ?? null;
    },
  );
  if (owner === null) return 'gone';
  const out = await deps.data.withUserTx(owner, async (tx) => {
    const row = await readForwardRow(tx, read.messageId);
    if (row === null) return null;
    let object: string | null = null;
    let text: string | null = null;
    const fx = applyEvent(row, read.event);
    await saveForwardRow(tx, read.messageId, fx.row, fx.lastResult);
    if (fx.forwarded) {
      const key = await markDelivered(tx, owner, read.messageId, read.event.at);
      object = key.objectKey;
      text = key.textKey;
    }
    if (fx.held === 'virus') await holdForVirus(tx, read.messageId);
    if (fx.failedTry)
      await failForwardTry(
        tx,
        read.messageId,
        read.event.at,
        fx.refusals === 'up' ? 'refused_address' : 'soft_bounced',
        retryAfterMinutes(row.tries),
      );
    if (fx.refusals === 'up') await countRefusal(tx, owner, 'refused');
    if (fx.complaint) await countRefusal(tx, owner, 'complaint');
    return { object, text };
  });
  if (out === null) return 'gone';
  const { object, text } = out;
  if (text !== null) await deps.deleteObject(text);
  if (object !== null && !(await othersOweIt(deps, object))) {
    // The object goes first, then the key: a stop in between is finished by the hourly clean-up.
    await deps.deleteObject(object);
    await deps.data.withUserTx(owner, (tx) => clearForwardedObject(tx, read.messageId));
  }
  return 'applied';
}

/** Another row, of anyone, that still waits for or holds this object. */
async function othersOweIt(deps: HandlerDeps, key: string): Promise<boolean> {
  const rows = await deps.data.withSystemTx(
    { scope: 'mail_forward', reason: 'who else is owed this message', trace: deps.trace() },
    (tx) => findMailObjects(tx, [key]),
  );
  return rows.some((r) => r.state === 'waiting' || r.state === 'held');
}
