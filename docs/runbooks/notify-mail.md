# Runbook: notification email and web push (T-717)

What this stands up: an SES sending identity, a configuration set, the bounce and complaint path (SNS, an encrypted SQS queue, a dead-letter queue and its alarm), and the web push key pair. Design: `docs/design/T-717.md` sections 3, 6, 9 and 13. The stack is `Autopilot-<env>-mail`; it exists only when the environment names a sending domain, and until then the workers keep the memory senders (staging before DNS is ready).

## 1. Turn it on for an environment

1. Pick the sending subdomain, such as `mail.example.com`. It must be a subdomain (the apex keeps its own mail). The sender is `notify@<domain>`; bounces return to `bounce.<domain>`.
2. Allow the services in the CloudFormation execution policy: `ses` and `sqs` join the list in `docs/runbooks/infra.md` step 1 (`sns` and `kms` are already there). Without them the deploy fails on the first SES resource.
3. Deploy with the domain in context (CDK context or `CDK_DEV_MAIL_DOMAIN`):

   ```sh
   cd infra
   pnpm exec cdk deploy Autopilot-dev-mail -c devMailDomain=mail.example.com
   ```

   The mail stack depends on the platform stack (alarm topic, secrets key) and never the reverse, so the platform deploys on its own. The pipeline never deploys it. After it is up, set the repository variable `AWS_<ENV>_MAIL_DOMAIN` so pipeline deploys of the services stack keep using it (deploy.md, Configuration).

## 2. DNS (the domain is not in Route 53)

The stack prints these as outputs. Add all of them at the DNS host:

| Record                 | Name                          | Value                                                  |
| ---------------------- | ----------------------------- | ------------------------------------------------------ |
| DKIM CNAME (three)     | `<token>._domainkey.<domain>` | `<token>.dkim.amazonses.com` (outputs `DkimRecord1-3`) |
| MAIL FROM MX           | `bounce.<domain>`             | `10 feedback-smtp.us-east-1.amazonses.com`             |
| MAIL FROM SPF TXT      | `bounce.<domain>`             | `"v=spf1 include:amazonses.com ~all"`                  |
| DMARC TXT (start soft) | `_dmarc.<domain>`             | `"v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>"`  |

Check in the SES console (or `aws sesv2 get-email-identity --email-identity <domain>`) that `VerifiedForSendingStatus` is true and DKIM is `SUCCESS`. Verification can take up to 72 hours. DMARC aggregate reports go to `dmarc@<domain>`: create that mailbox or alias (or point `rua` at an existing one) before relying on the record, and read the reports weekly until the move to `p=reject`. Move to `p=reject` after a clean week of DMARC reports.

## 3. The web push key pair

Generate once per environment. The private key never leaves Secrets Manager.

```sh
npx web-push generate-vapid-keys --json   # {"publicKey": "...", "privateKey": "..."}
aws secretsmanager put-secret-value \
  --secret-id autopilot/<env>/notify-vapid \
  --secret-string '{"subject":"mailto:ops@<domain>","publicKey":"<public>","privateKey":"<private>"}'
```

Put the same **public** key in CDK context as `<env>VapidPublicKey`; the services stack sets it as `VAPID_PUBLIC_KEY` on the API (it is public; the Settings screen needs it). Replacing the pair invalidates every existing push subscription, so do it only if the private key may have leaked; users turn push back on from Settings.

## 4. Settings the services read

`NotifyMail.workerEnvironment()` (`infra/src/constructs/mail.ts`) names the three values the workers service needs and the one secret id: `SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`, `NOTIFY_EVENTS_QUEUE_URL`, `NOTIFY_VAPID_SECRET_ID`. None is a secret. The services stack (`plainEnvironment`) sets all four on the workers service, together with `KMS_NOTIFY_KEY_ID` (the notify key) and the secret `NOTIFY_KEYS`, only when the mail stack exists; the group is all or nothing, because a partly set group refuses to boot. Before the first deploy with mail, add a `NOTIFY_KEYS` field to the `notify-hmac-key` secret (`1:<base64 of 32 random bytes>`; a new version goes first in the list, old ones stay so unsubscribe links keep working). The API gets `KMS_NOTIFY_KEY_ID` (and `VAPID_PUBLIC_KEY` when set) in the same case. The workers task role reads the VAPID secret itself; it is not injected as an environment variable.

## 5. Live test (acceptance criterion 1)

SES starts in the sandbox: it only sends to verified addresses. Until production access is granted:

1. Verify one recipient: `aws sesv2 create-email-identity --email-identity <your address>` and click the link.
2. Trigger a `needs_you` notification for a test user with that address. Expect: one email from `notify@<domain>`, `List-Unsubscribe` and `List-Unsubscribe-Post` headers, an unsubscribe link that opens `/u/<token>` and a POST that suppresses the address.
3. Send to the SES bounce simulator (`bounce@simulator.amazonses.com`) and complaint simulator (`complaint@simulator.amazonses.com`) from a test user; the queue drains and the address is suppressed (no raw address in any log).
4. Request SES production access (cole, in the console: use case "transactional account and job-search notifications", the unsubscribe flow, the bounce handling above).

## 6. Alarms

- **`autopilot-<env>-notify-events-dlq`**: a bounce or complaint event failed five times. Suppression may be behind, so mail could still go to an address that bounced. Read a message from the DLQ (`aws sqs receive-message`, the key policy lets the workers role only, so use the break-glass role), fix the cause (usually a bad parse or a database outage), then redrive: `aws sqs start-message-move-task --source-arn <dlq arn>`.
- **`autopilot-<env>-ses-bounce-rate`** (above 5%) and **`autopilot-<env>-ses-complaint-rate`** (above 0.1%): SES pauses sending for the whole AWS account when reputation stays bad, which stops every email, not just ours. Act the same hour: stop sending (clear `SES_FROM_ADDRESS` on the workers service so the sender is disabled, or set the configuration set's `sendingEnabled` false), look at which addresses bounced or complained in the suppression list, check the bounce loop is draining (the DLQ alarm above), and only then resume. Do not wait for SES to pause us.
- **`NotifySenderUnavailable`**: SES refused the account or the identity (paused sending, suspension, unverified MAIL FROM). Messages are released and retried, so nothing is lost while the outbox still has attempts left; fix the account state first. A long pause uses up the attempts and the rows go `dead`. That is the right outcome (this alarm has already fired), but they do not send by themselves once SES is back: open the admin console's dead outbox page (`/outbox`), filter for the `notify.*` topics, and requeue each row with a ticket reference (T-711). A requeued row gets a fresh set of retries and is recorded in the owning user's audit trail. Check `GetAccount` shows `SendingEnabled: true` before requeueing, or the rows die again.
- **`NotifyKeyOtherCaller`**: something other than the workers role decrypted a push secret. Treat as an incident (`docs/runbooks/incident-response.md`).

## 7. Keys

- The events key (`alias/autopilot/<env>/mail-events`) is separate from the notify key. The notify key opens push secrets and only the notify job may use it, so SES, SNS and SQS are kept out of its policy.
- `notify-hmac-key` (K_notify) rotation: add a new version and keep the old ones; the address hash is computed under every retained version, so rotating never un-suppresses an address.
