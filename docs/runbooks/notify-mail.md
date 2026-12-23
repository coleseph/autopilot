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

   The mail stack depends on the platform stack (alarm topic, secrets key) and never the reverse, so the platform deploys on its own.

## 2. DNS (the domain is not in Route 53)

The stack prints these as outputs. Add all of them at the DNS host:

| Record                 | Name                          | Value                                                  |
| ---------------------- | ----------------------------- | ------------------------------------------------------ |
| DKIM CNAME (three)     | `<token>._domainkey.<domain>` | `<token>.dkim.amazonses.com` (outputs `DkimRecord1-3`) |
| MAIL FROM MX           | `bounce.<domain>`             | `10 feedback-smtp.us-east-1.amazonses.com`             |
| MAIL FROM SPF TXT      | `bounce.<domain>`             | `"v=spf1 include:amazonses.com ~all"`                  |
| DMARC TXT (start soft) | `_dmarc.<domain>`             | `"v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>"`  |

Check in the SES console (or `aws sesv2 get-email-identity --email-identity <domain>`) that `VerifiedForSendingStatus` is true and DKIM is `SUCCESS`. Verification can take up to 72 hours. Move to `p=reject` after a clean week of DMARC reports.

## 3. The web push key pair

Generate once per environment. The private key never leaves Secrets Manager.

```sh
npx web-push generate-vapid-keys --json   # {"publicKey": "...", "privateKey": "..."}
aws secretsmanager put-secret-value \
  --secret-id autopilot/<env>/notify-vapid \
  --secret-string '{"subject":"mailto:ops@<domain>","publicKey":"<public>","privateKey":"<private>"}'
```

Set the same **public** key as `VAPID_PUBLIC_KEY` on the API service (it is public; the Settings screen needs it). Replacing the pair invalidates every existing push subscription, so do it only if the private key may have leaked; users turn push back on from Settings.

## 4. Settings the services read

`NotifyMail.workerEnvironment()` (`infra/src/constructs/mail.ts`) names the three values the workers service needs and the one secret id: `SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`, `NOTIFY_EVENTS_QUEUE_URL`, `NOTIFY_VAPID_SECRET_ID`. None is a secret. The workers task role reads the VAPID secret itself; it is not injected as an environment variable.

## 5. Live test (acceptance criterion 1)

SES starts in the sandbox: it only sends to verified addresses. Until production access is granted:

1. Verify one recipient: `aws sesv2 create-email-identity --email-identity <your address>` and click the link.
2. Trigger a `needs_you` notification for a test user with that address. Expect: one email from `notify@<domain>`, `List-Unsubscribe` and `List-Unsubscribe-Post` headers, an unsubscribe link that opens `/u/<token>` and a POST that suppresses the address.
3. Send to the SES bounce simulator (`bounce@simulator.amazonses.com`) and complaint simulator (`complaint@simulator.amazonses.com`) from a test user; the queue drains and the address is suppressed (no raw address in any log).
4. Request SES production access (cole, in the console: use case "transactional account and job-search notifications", the unsubscribe flow, the bounce handling above).

## 6. Alarms

- **`autopilot-<env>-notify-events-dlq`**: a bounce or complaint event failed five times. Suppression may be behind, so mail could still go to an address that bounced. Read a message from the DLQ (`aws sqs receive-message`, the key policy lets the workers role only, so use the break-glass role), fix the cause (usually a bad parse or a database outage), then redrive: `aws sqs start-message-move-task --source-arn <dlq arn>`.
- **`NotifySenderUnavailable`**: SES refused the account or the identity (paused sending, suspension, unverified MAIL FROM). Messages are released and retried, so nothing is lost; fix the account state first.
- **`NotifyKeyOtherCaller`**: something other than the workers role decrypted a push secret. Treat as an incident (`docs/runbooks/incident-response.md`).

## 7. Keys

- The events key (`alias/autopilot/<env>/mail-events`) is separate from the notify key. The notify key opens push secrets and only the notify job may use it, so SES, SNS and SQS are kept out of its policy.
- `notify-hmac-key` (K_notify) rotation: add a new version and keep the old ones; the address hash is computed under every retained version, so rotating never un-suppresses an address.
