/**
 * What leaves us for Apple and Google (T-934 D4, section 6). A native payload carries no text: the
 * visible words come from localization keys that ship in the app, so the only values are the
 * notification kind, its opaque id, fixed key names and fixed delivery options. The schemas are
 * strict, so there is no field left to put a job, a company or a person into, and each sender
 * parses its own output with them before it sends.
 */
import { NOTIFICATION_KINDS } from '@autopilot/contracts';
import { z } from 'zod';

const Kind = z.enum(NOTIFICATION_KINDS);
const Nid = z.uuid();

export const nativeTitleKey = (kind: string): string => `notify.${kind}.title`;
export const nativeBodyKey = (kind: string): string => `notify.${kind}.body`;

export const ApnsPayload = z
  .strictObject({
    aps: z.strictObject({
      alert: z.strictObject({ 'title-loc-key': z.string(), 'loc-key': z.string() }),
      sound: z.literal('default'),
      'mutable-content': z.literal(0),
    }),
    kind: Kind,
    nid: Nid,
  })
  .refine(
    (p) =>
      p.aps.alert['title-loc-key'] === nativeTitleKey(p.kind) &&
      p.aps.alert['loc-key'] === nativeBodyKey(p.kind),
    'the localization keys must be the kind’s own',
  );
export type ApnsPayload = z.infer<typeof ApnsPayload>;

export const FcmMessage = z
  .strictObject({
    message: z.strictObject({
      token: z.string().min(100).max(4096),
      data: z.strictObject({ kind: Kind, nid: Nid }),
      android: z.strictObject({
        priority: z.enum(['high', 'normal']),
        ttl: z.literal('86400s'),
        collapse_key: Nid,
        notification: z.strictObject({
          title_loc_key: z.string(),
          body_loc_key: z.string(),
          tag: Nid,
        }),
      }),
    }),
  })
  .refine((m) => {
    const { data, android } = m.message;
    return (
      android.notification.title_loc_key === nativeTitleKey(data.kind) &&
      android.notification.body_loc_key === nativeBodyKey(data.kind) &&
      android.collapse_key === data.nid &&
      android.notification.tag === data.nid
    );
  }, 'the localization keys must be the kind’s own, and the collapse key the notification id');
export type FcmMessage = z.infer<typeof FcmMessage>;

/** Builds the APNs body for one notification, or throws when it does not fit the schema. */
export function apnsPayload(kind: string, nid: string): ApnsPayload {
  return ApnsPayload.parse({
    aps: {
      alert: { 'title-loc-key': nativeTitleKey(kind), 'loc-key': nativeBodyKey(kind) },
      sound: 'default',
      'mutable-content': 0,
    },
    kind,
    nid,
  });
}

/** Builds the FCM v1 request body for one notification, or throws when it does not fit. */
export function fcmMessage(token: string, kind: string, nid: string, urgent: boolean): FcmMessage {
  return FcmMessage.parse({
    message: {
      token,
      data: { kind, nid },
      android: {
        priority: urgent ? 'high' : 'normal',
        ttl: '86400s',
        collapse_key: nid,
        notification: {
          title_loc_key: nativeTitleKey(kind),
          body_loc_key: nativeBodyKey(kind),
          tag: nid,
        },
      },
    },
  });
}
