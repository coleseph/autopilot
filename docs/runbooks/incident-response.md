# Incident response (T-510 G6)

Who does what when something goes wrong with user data, credentials or the product's behaviour toward employers. The launch gate (`docs/security/launch-gate.md`, G6) checks that this file has every section below and that a tabletop ran within 90 days of launch.

Controls marked **gap** don't exist yet. Each is a launch-gate carry-over, and the gate stays red until it's built.

## Severity

| Level | Meaning                                                                                                      | Examples                                                                                                                                                      | Response                                      |
| ----- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| SEV1  | Confirmed or likely exposure of S2 or S3 data, credential compromise, or the product acting wrongly at scale | A leaked database credential; Gmail tokens readable by the wrong role; an Auto run submitting to a real employer outside the SubmitGate; a mass outreach send | Page now, all hands, notify (below)           |
| SEV2  | A control failed but no exposure is known yet                                                                | The `PrivacyWorkersDekUnwrap` alarm with no explanation; an RLS drift test red on main; a WAF bypass report                                                   | Same day; decide within 4 h whether it's SEV1 |
| SEV3  | A weakness with no active exploitation                                                                       | A dependency CVE without a reachable path; a pen-test medium                                                                                                  | Normal backlog, with a fix date               |

## Roles

- **Incident lead:** cole, until there is staff. Owns decisions, notification and the timeline.
- **Investigator:** the on-call build lane (an Opus session) with read-only access: CloudTrail, CloudWatch Logs, the audit_events export, and the RDS read replica if one exists. It never has write access to production data.
- **Scribe:** the investigator keeps a timestamped log in the incident ticket from the first minute.

## First hour

1. Open an incident ticket (private repository issue labelled `incident`, no user data in it) and start the timeline.
2. Classify the severity. If unsure, call it SEV1 and downgrade later.
3. Contain with the matching playbook below. Prefer reversible switches over deletes.
4. Preserve evidence before changing anything you'd lose (next section).
5. Decide by minute 60 whether notification clocks have started, and write down why.

## Containment

| Scenario                                                                | Steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Leaked AWS or database credential                                       | Disable the access key or rotate the secret in Secrets Manager (`docs/runbooks/infra.md`). Force new ECS deployments so tasks pick up the new secret. Review CloudTrail for use of the old credential.                                                                                                                                                                                                                                                                                                                                |
| Web session or account takeover                                         | Revoke the user's sessions at WorkOS (`revokeSessions`, T-103/T-210) and their extension pairings (`revokePairing`). Bulk, across users: `pnpm ops:revoke sessions --before now --staff <your staff id>` signs out every web session whose last sign-in is earlier (each is also revoked at WorkOS when next seen); `pnpm ops:revoke pairings --before now --staff <id>` kills every extension pairing. Takes effect within 15 s; check with `pnpm ops:revoke status` (T-510 CO-8).                                                   |
| Gmail token exposure                                                    | Alarm: `CredentialsKeyOtherCaller` (a `kms:Decrypt` of the credentials key by anything but the gmail workers or privacy workers role, CO-18). Disconnect affected mailboxes through the inbox worker's disconnect path (`gmail.disconnect`), which revokes the token at Google and purges it. If the credentials KMS key may be compromised, rotate it and disconnect everyone. Notify Google as below.                                                                                                                               |
| User DEK or data key exposure                                           | `PrivacyWorkersDekUnwrap`, `WorkersDekUnwrap` (any call is an incident), `DataKeyDecryptDenied`, or a CloudTrail review shows unexplained `kms:Decrypt` on the data key. Scale the `privacy-workers` service to zero, or remove `EnvelopeKeysUnwrapOnly` from `PrivacyWorkers` (ADR-0026) and redeploy the infra stack; exports and deletions pause, nothing is lost. Rotate the CMK. Shred DEKs (`UserKeyring.shred`) only on a confirmed breach of specific users, because shredding destroys their data.                           |
| Extension compromise                                                    | Unpublish the store build and publish a fixed one. Then refuse every older build: `pnpm ops:switch min-version <fixed version> --staff <your staff id>` (T-510 CO-8). Within 15 s every API task answers extension calls, token refresh and pairing from older builds with 426 `upgrade_required`; the extension keeps its pairing and tells the user to update. `pnpm ops:switch min-version none` removes the minimum. Revoke all pairings if a build may hold stolen tokens: `pnpm ops:revoke pairings --before now --staff <id>`. |
| Auto runner misbehaving                                                 | Turn on the global switch: `pnpm ops:switch on auto.kill --staff <your staff id>` (T-510 CO-8). The SubmitGate reads `auto.kill` on every check (`createDbAutoKill`; the attempt API uses `isAutoKilled(tx)`): while it is on, or unreadable, nothing submits. Auto is also off by default and per-user.                                                                                                                                                                                                                              |
| Outbound abuse (agents, outreach)                                       | `pnpm ops:switch on agents.kill.all --staff <your staff id>` stops every agent (or `agents.kill.outreach` for one type): no run starts, a running run stops before its next step, and approvals are refused. Agents never send; the user does, through mailto or copy. Per-user suppression exists (T-604). Check with `pnpm ops:switch status`.                                                                                                                                                                                      |
| Native push misbehaving (APNs, FCM)                                     | `pnpm ops:switch on notify.native_push.kill --staff <your staff id>` (T-934): no APNs or FCM send, web push unaffected. The workers read it before each native send; while it is on, or unreadable, native targets are skipped. Turn it off with `off`. Check with `pnpm ops:switch status`.                                                                                                                                                                                                                                          |
| App purchase links need to disappear (a store objects, or a fee ruling) | `pnpm ops:switch on billing.links.off.ios --staff <your staff id>` (or `billing.links.off.android`) (T-933): the app hides Upgrade and Manage payment within about a minute, with no release, and the API refuses an app checkout with 403 `purchase_links_off`. An unreadable switch counts as on. Web billing is unaffected. Turn it off with `off`.                                                                                                                                                                                |
| Malicious upload or site content                                        | Quarantine through the file scan path. Take a generated site down with `docs/runbooks/site-takedown.md`.                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Evidence

- CloudTrail: the S3 log archive is under Object Lock and can't be altered. The CloudWatch Logs copy (30 days) is for queries.
- App logs: CloudWatch, which carries trace ids and never S2 or S3 values.
- `audit_events`: export the affected users' rows with the analytics role, ids and actions only.
- Snapshot the RDS instance before any data fix, and tag it `incident-<ticket>`. The snapshot holds user data, so it falls under the same deletion obligations (`docs/runbooks/restore.md`).
- Never copy user data into the ticket, chat or an LLM prompt.

## Notification

| Who                     | When                                                                                                                   | How                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Affected users          | Without unreasonable delay, and within the shortest applicable US state deadline (counsel keeps the table current, G4) | The account-notice email kind (T-210 `ACCOUNT_KINDS`, not switchable off) plus an in-app banner |
| State attorneys general | Where the state law requires it, by the threshold and deadline counsel confirms                                        | Counsel sends it                                                                                |
| Google                  | Any incident involving Gmail user data, as the Google API Services User Data Policy requires                           | cole, through the Google Cloud console support channel                                          |
| Subprocessors           | When their service is involved or holds affected data                                                                  | Their security contact (docs/legal/subprocessors.md)                                            |
| Stripe                  | Only if payment data could be involved. Card data never reaches our systems (Stripe Elements)                          | Stripe support                                                                                  |

## Post-incident

- Within 5 working days: a blameless review in the ticket covering the timeline, root cause, what detected it, what slowed the response, and fixes with owners and dates.
- Every fix gets a test that would have caught it, and a threat-model update where a threat's rating changed (G8).
- Add any new gap to the launch gate carry-overs (`register/launch_gate.py`, G12).

## Tabletop

Run a 60-minute tabletop before launch on the "Gmail token exposure" scenario, with cole as lead and a build lane as investigator. Record the date in `register/launch_gate.py` (`TABLETOP_ON`) and file the notes in the compliance bucket.
