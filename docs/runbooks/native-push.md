# Native push (APNs and FCM) runbook (T-934)

Design: `docs/design/T-934.md`. Part 4 (secrets, Apple and Firebase setup) is below.

## What is on

- Phones register their APNs or FCM token with `PUT /v1/notifications/push/native` (mobile audience only). The API seals the token under the notify key and stores a keyed hash.
- The workers send a text-free payload (kind, notification id, fixed localization keys) through APNs HTTP/2 and FCM HTTP v1. Outside local and test, APNs is real only when `NOTIFY_APNS_SECRET_ID` is set; FCM is real only when `NOTIFY_FCM_PROJECT_ID`, `NOTIFY_FCM_AUDIENCE` and `NOTIFY_FCM_SERVICE_ACCOUNT` are all set. A provider without its settings is off, with a boot warning, and nothing else changes.
- A phone is a target only while its pairing is live: not revoked, not used, not expired, and its family started after the `pairings.not_before` floor.

## Stop it

`pnpm ops:switch on notify.native_push.kill --staff <your staff id>` stops every APNs and FCM send within one send; web push is unaffected. `off` turns it back on. While the switch is unreadable, native sends are skipped.

## Egress

The native senders reach only `api.push.apple.com`, `api.sandbox.push.apple.com` and `fcm.googleapis.com` (plus `sts.googleapis.com` and `iamcredentials.googleapis.com` for federation in part 4), all on 443. The hosts are constants pinned by `NOTIFY_EGRESS_HOSTS` in `packages/contracts/src/notifications.ts`, and `apps/workers/src/notify/native-egress.test.ts` fails on any other hostname in the sender sources. Worker egress is already 443-only at the security group; a network-level host allowlist for worker egress is a later infra option.

## Audit

`notify.push_native_registered`, `notify.push_native_removed`, `notify.push_token_moved` (the same token was registered by another account; no account is named) and `notify.push_gone` (the provider said the token is dead and the row was deleted). Reasons `push_apns` and `push_fcm` name the provider; no token, hash or endpoint is ever logged or audited.

## One-time setup (cole), per environment

Nothing here is automatic: the stack only creates an empty secret and reads the settings you give it.

### Apple (APNs)

1. In the Apple developer account, Keys, create a key with Apple Push Notifications service enabled. Download the `.p8` once; Apple will not show it again. Note the Key ID and the Team ID.
2. Put the key in the secret `autopilot/<env>/notify-apns` as JSON: `{"teamId":"<10 chars>","keyId":"<10 chars>","bundleId":"<app bundle id>","privateKey":"<contents of the .p8, with real newlines>"}`. Use the AWS console or `aws secretsmanager put-secret-value`; never a file in the repo, a chat or an environment variable.
3. The workers read it on the first native push. Staging builds use the sandbox host, production the production host; the app's bundle id must match.
4. Rotate by creating a new key in Apple's portal, writing it to the secret and revoking the old key. A page named `ApnsSecretReadByOther` means something other than the workers read the key: rotate it at once.

### Google (FCM through workload identity federation)

No Google key file exists anywhere. The workers prove their AWS task role to Google and get one-hour tokens.

1. Create a Firebase project (or reuse one) and add the Android app. Note the project id.
2. In Google Cloud for that project: IAM, Workload Identity Federation, create a pool and an AWS provider with the AWS account id. Add an attribute condition that allows only the workers task role, `assertion.arn.startsWith("arn:aws:sts::<account>:assumed-role/autopilot-<env>-workers-task/")` (check the exact role name in the stack output).
3. Create a service account with only the role Firebase Cloud Messaging API Admin (`roles/firebasecloudmessaging.admin`), and grant `roles/iam.workloadIdentityUser` on it to the principal set of that pool, limited to the same role. Enable the Firebase Cloud Messaging API, IAM Service Account Credentials API and Security Token Service API.
4. Give the stack three settings (CDK context, per environment): `<env>FcmProjectId`, `<env>FcmAudience` (`//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`) and `<env>FcmServiceAccount` (the service account email). All three or none; synth refuses a partial or malformed set.
5. Deploy. Outside local and test, FCM turns on at the next worker start. A send that cannot get a token fails the delivery and is retried; it never sends elsewhere.

### Checking it

Register a test phone, send a notification, and look for `notify.push_native_registered` and no `push_gone`. To stop everything, use the kill switch above.
