# Native push (APNs and FCM) runbook (T-934)

Design: `docs/design/T-934.md`. This runbook grows with part 4 (secrets, Apple and Firebase setup).

## What is on

- Phones register their APNs or FCM token with `PUT /v1/notifications/push/native` (mobile audience only). The API seals the token under the notify key and stores a keyed hash.
- The workers send a text-free payload (kind, notification id, fixed localization keys) through APNs HTTP/2 and FCM HTTP v1. Outside local and test, APNs is real only when `NOTIFY_APNS_SECRET_ID` is set; FCM stays off until part 4 adds its access-token provider.
- A phone is a target only while its pairing is live: not revoked, not used, not expired, and its family started after the `pairings.not_before` floor.

## Stop it

`pnpm ops:switch on notify.native_push.kill --staff <your staff id>` stops every APNs and FCM send within one send; web push is unaffected. `off` turns it back on. While the switch is unreadable, native sends are skipped.

## Egress

The native senders reach only `api.push.apple.com`, `api.sandbox.push.apple.com` and `fcm.googleapis.com` (plus `sts.googleapis.com` and `iamcredentials.googleapis.com` for federation in part 4), all on 443. The hosts are constants pinned by `NOTIFY_EGRESS_HOSTS` in `packages/contracts/src/notifications.ts`, and `apps/workers/src/notify/native-egress.test.ts` fails on any other hostname in the sender sources. Worker egress is already 443-only at the security group; a network-level host allowlist for worker egress is a later infra option.

## Audit

`notify.push_native_registered`, `notify.push_native_removed`, `notify.push_token_moved` (the same token was registered by another account; no account is named) and `notify.push_gone` (the provider said the token is dead and the row was deleted). Reasons `push_apns` and `push_fcm` name the provider; no token, hash or endpoint is ever logged or audited.
