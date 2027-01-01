/**
 * The daily notice that employers' replies are held (T-1016 section 6). Every 10 minutes: for each
 * person with held mail nobody told them of, at 9:00 to 11:59 in their own time zone, queue one
 * `notify.mail_held` under a key per local day, so it goes out once a day. Held rejections alone
 * wait for Monday, so there is one at least every week. Nothing of the mail is read here.
 */
import { enqueueOutbox, peopleToTell, userTimeZone, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { localParts } from './prefs.js';

const NOTICE_HOUR = 9;
const BATCH = 500;
const MONDAY = 1;

export const heldNoticeKey = (userId: string, localDay: string): string =>
  `mail_held:${userId}:${localDay}`;

/** The local day `YYYY-MM-DD`, the hour, and whether it is a Monday, in the person's zone. */
function localDay(at: Date, zone: string): { day: string; monday: boolean; hour: number } {
  const p = localParts(at, zone);
  return {
    day: p.date,
    monday: new Date(`${p.date}T12:00:00Z`).getUTCDay() === MONDAY,
    hour: p.hour,
  };
}

export async function runHeldNotice(deps: {
  readonly data: Pick<DataAccess, 'withSystemTx' | 'withUserTx'>;
  readonly now?: () => Date;
}): Promise<{ queued: number }> {
  const at = (deps.now ?? (() => new Date()))();
  const people = await deps.data.withSystemTx(
    { scope: 'mail_held_notice', reason: 'find people to tell', trace: currentOrigin() },
    (tx) => peopleToTell(tx, BATCH),
  );
  let queued = 0;
  for (const p of people) {
    queued += await deps.data.withUserTx(p.userId, async (tx) => {
      const zone = (await userTimeZone(tx, p.userId)) ?? 'UTC';
      const local = localDay(at, zone);
      if (local.hour < NOTICE_HOUR || local.hour >= NOTICE_HOUR + 3) return 0;
      if (!p.moreThanRejections && !local.monday) return 0;
      const put = await enqueueOutbox(tx, {
        userId: p.userId,
        topic: 'notify.mail_held',
        payload: { userId: p.userId },
        trace: currentOrigin(),
        idempotencyKey: heldNoticeKey(p.userId, local.day),
      });
      return put ? 1 : 0;
    });
  }
  return { queued };
}
