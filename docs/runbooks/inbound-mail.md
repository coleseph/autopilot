# Runbook: employers' replies to our addresses (T-1014)

What this stands up: a mail domain that employers write to, a gate that decides whether a message may be stored, an encrypted bucket and a queue. Design: `docs/design/T-1013.md`. The stack is `Autopilot-<env>-job-mail`. It exists only where the environment names a job mail domain, and it receives nothing until step 4 below.

Two kinds of address, on two hosts, so that SES keeps them apart before any code of ours runs:

| Host          | Who writes there                                  | Prefix         | Backstop |
| ------------- | ------------------------------------------------- | -------------- | -------- |
| `<domain>`    | employers (way 1). Ours is the **only** copy      | `application/` | 21 days  |
| `in.<domain>` | the person's own rule, which sends a copy (way 2) | `forwarding/`  | 7 days   |

**What is not there yet.** Do not do step 4 before all three are:

- **The test message from outside** (T-1013 section 10). It needs a sender outside our SES account, whose credentials lie in Secrets Manager with an alarm of their own, and the domain. Without it nothing would notice that mail no longer reaches us. Its address belongs to no person, so it never shows in anybody's list.
- **The notice about held mail** (T-1015 in the app, T-1016 by email). The clean-up deletes only what a person was told of, so until then held mail stays and pages after 8 days.
- **Forwarding** (T-1016), which also sends the one bounce for a closed address. The mail service cannot send anything.

## 1. The domain

It is permanent. Employers keep an address for years, and whoever holds a lapsed domain reads every later reply. cole picks it once the product has its final name (their answer of 2026-12-31, T-1013 section 11). It must not be the product's domain or the one our notifications come from; the synth refuses that.

1. Register it in Route 53 for 10 years, with automatic renewal and transfer lock. The registrant's contact address must be at a domain we do not host ourselves.
2. The registrar makes a hosted zone of its own. Delete that one after step 2 below, so that only ours is left.
3. Write here who owns the renewal and which card pays for it: **nobody yet**.
4. Leave the organization policy for section 2: it would deny step 2 and the change of name servers.

Dev and staging use a subdomain of a test domain. Add the output `NameServers` as NS records in the parent zone.

## 2. Deploy

```sh
cd infra
pnpm exec cdk deploy Autopilot-dev-job-mail -c devJobMailDomain=<domain>
```

First check the account's Lambda quota (Service Quotas, "Concurrent executions"). The gate reserves 10, the resume sandbox and break-glass reserve 17, and AWS keeps 100 unreserved. A new account may have less, and then the deploy fails.

It depends on the platform stack and never the reverse. The pipeline does not deploy it, but the services stack imports from it: it runs the mail service. So deploy this stack first, and again before a release that changes it. After it is up, set the repository variable `AWS_<ENV>_JOB_MAIL_DOMAIN` (deploy.md, Configuration). Then set the output `NameServers` at the registrar and wait until SES shows the identity as verified.

DNSSEC: when the zone answers from the new name servers, take the DS record from the Route 53 console (hosted zone, "DNSSEC signing", "Establish chain of trust") and add it at the registrar. A wrong DS record makes the domain unreachable, so check with `dig +dnssec MX <domain> @8.8.8.8` within the hour.

**Last, in production, once that answer is right:** attach `infra/org/job-mail-domain.scp.json` from the management account, as in infra.md, "Organization SCP". It denies everyone giving up the domain, its zone, its DNSSEC or its contact, and changing the key of section 3. No role is spared, because an administrator could make one with that name. On the rare day a change is needed, detach the policy in the management account, make the change, and attach it again the same day. Two effects to know: a deploy that changes the template of the address key makes CloudFormation call `UpdateSecret`, so it fails while the policy is attached; and the Route 53 denies cover every zone of the account, not the mail domain's alone.

## 3. The key of the addresses

`autopilot/<env>/job-mail-address-key` is made by the deploy. **It can never change or be lost.** An address that someone gave up exists only as a hash under this key, so that nobody else ever gets it. A new key would forget those and break every open address too. It is in no rotation. Before the first real address is given out in production, put a copy in the company's password vault, and write the date here: **not done**.

## 4. Turn receiving on

CloudFormation cannot make a rule set the active one:

```sh
aws ses set-active-receipt-rule-set --rule-set-name autopilot-<env>-job-mail
```

Running it without a name stops receiving. As far as we know SES then refuses mail for good, and the employer's server does not try again: the reply is lost to us, and the employer gets an error. So do it only when mail must not come in at all, and never to repair the gate or the sorter. A queue that waits loses nothing.

## 5. To record on the dev account before anyone gets an address

AWS does not document these, and the code must not rest on a guess. Write the date and the answer in the table.

| Question                                                                                         | Answer      |
| ------------------------------------------------------------------------------------------------ | ----------- |
| The gate throws. Does SES store the message, drop it or try again?                               | not yet run |
| The gate runs out of time (20 seconds)                                                           | not yet run |
| How long does the gate's first message after an idle hour take? It gets 12 seconds, later ones 2 | not yet run |
| Is the domain verified, and does SES receive for it, with DKIM signing off?                      | not yet run |
| The gate is switched off (`put-function-concurrency` 0)                                          | not yet run |
| The envelope sender of a copy that a Gmail rule forwards                                         | not yet run |
| The same from Outlook.com                                                                        | not yet run |
| Is SPF `PASS` in SES's verdict for both?                                                         | not yet run |
| Does the employer's DKIM signature survive in both? Count 20 messages each                       | not yet run |
| Is SES's **DMARC** verdict `PASS` for those copies? Only then may a copy move an application     | not yet run |
| The announcement of a message with 100 KB of headers: is `headersTruncated` true?                | not yet run |

**No address pauses by itself before the three rows about the envelope are filled in** (T-1013 section 7). The gate counts drops from the first day. A drop counts toward a pause only when the host in its envelope sender is in `PROVEN_FORWARDERS` (`packages/inbox/src/job-mail/gate.ts`), and that list is empty. When the rows for a provider are filled in, add its host there in a pull request that quotes them. T-1017 tells the person that their address is paused, and starts it again.

One more row to fill in, for the clean-up:

| Question                                                                                                                                                            | Answer      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Is the first line of a stored message `Received: from … by inbound-smtp.… for <our address>; …`, written by SES, also when the message is for two of our addresses? | not yet run |

## 6. The mail service

`autopilot-<env>-mail-workers` runs `mail.js` of the workers image: a program of its own, not a `WORKER_ROLE`, because the worker runtime opens the workflow tables and this login may not. Its login is `autopilot_mail_login` (db-iam.md). It takes up to eight messages at a time, reads each in a child process without rights, and takes a message off the queue only when it is sorted. In production one to six tasks run, by the age of the oldest message.

- One line `job mail sorted` for each message, with what became of it: `sorted` (a copy, deleted), `waiting` or `held` (way 1, ours is the only copy), `copy` (had it before), `refused` (the gate's checks failed the second time), `gone` (the object was deleted before).
- `job mail not sorted` names the class of the error and nothing else. The queue brings the message again after two minutes, five times at most.
- **Stopping it loses nothing.** Set the desired count to 0 to stop sorting; the queue keeps announcements for 7 days and the bucket keeps way 1 mail for 21.
- **Measured** on 2026-12-31 with made-up mail and no model call: 20 messages a second for 30 seconds in one process on 4 processors, half of them done in 0.10 seconds and the slowest in 0.15. Reading one message costs about 0.1 seconds of processor time, so one task with one processor carries about 8 a second, and six carry the target twice over.

### The clean-up

Each task looks at every way 1 message in the bucket when it starts and once an hour after that. Two at the same time do no harm.

| What it finds                                              | What it does                                                                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| held, and its owner was told 7 days ago or more            | deletes it. The row stays and says `deleted`                                                                                                             |
| still owed to somebody, and in the bucket for over 13 days | writes it anew, so that the 21 days of the bucket start again                                                                                            |
| no row after a day                                         | holds it as `unhandled` under its owner's name. Sorting it later, from the dead letters, still works and replaces that                                   |
| no row, and the address is closed or its account is gone   | deletes it, as the gate would have turned it away                                                                                                        |
| no row, and the message does not say whom it was for       | keeps it, and pages every hour as `lost`. Find the announcement in the dead letters by the SES message id, which is the name of the object after the `/` |

An `unhandled` message was never checked by us: SES's word about spam and viruses was in the announcement. T-1016 has to look at the `X-SES-Virus-Verdict` line before it sends one on.

## 7. Alarms

- **`autopilot-<env>-job-mail-oldest`** (over 5 minutes): the sorter is down or behind. Look at the mail service first (section 6). No way 1 message is lost for 21 days.
- **Fewer than one mail task for five minutes** (`JobMailDown` in the services stack): look at the service events. A wrong setting ends the task at once with exit code 78 and names the setting.
- **`NeedsALook`** in the services stack: the log line `job mail needs a look` has the counts. `unhandled`: a message was not sorted within a day; look for the cause as for the dead letters. `lost`: see the table in section 6. `untold`: a message is held for over 8 days and nobody told its owner; the notice is broken. `overdue`: a message waits for over a day to be sent on. `heavy`: people with more than 1 GB held.
- **`NotTidied`** in the services stack: no clean-up has worked for three hours. Held mail is safe until it is 21 days old. Look for `job mail clean-up failed` and `job mail not tidied` in the log.
- **`autopilot-<env>-job-mail-dlq`**: a message failed five times. It is still in the bucket. Find the cause in the sorter's log (it names the class of the error, never the sender), fix it, then `aws sqs start-message-move-task --source-arn <dlq arn>`. The queue keeps the announcement for 7 days.
- **`autopilot-<env>-job-mail-gate-errors`**: the gate failed or found no free instance. What SES did with the mail stands in section 5.
- **`autopilot-<env>-job-mail-gate-slow`** and **`-gate-blind`**: the database is slow or away. One message judged without it is enough for the second. Application mail goes through, forwarded copies are stopped, and the people have the originals. Fix the database.
- **`autopilot-<env>-job-mail-gate-unreadable`**: SES sent the gate something it cannot read, so SES changed its event. Application mail is stored, forwarded copies are stopped. Compare the event with `SesEvent` in `gate-handler.ts`.
- **`autopilot-<env>-job-mail-path-changed`**: somebody changed the receipt rules, the topic, the bucket or a record of the zone. A deploy of this stack and section 4 page too, so say so to whoever is on call before. If nobody did either, treat it as an incident: look at who and what in CloudTrail, and put it back with a deploy.
- **`autopilot-<env>-job-mail-unknown`** (over 2,000 in an hour): someone may be trying out addresses. SES can block a server by IP (`create-receipt-filter`). We never answer such mail.
- **`autopilot-<env>-JobMailKeyUsedByOther`**: something other than the two mail services opened mail or tried to. Treat it as an incident (incident-response.md). Reading a person's mail by hand is not allowed, also not to help them.

## 8. The readable copy (T-1015)

The text of a reply to an application address can be read in the app for 7 days (T-1013 section 5). It lies in its own
bucket (`job-mail-copies`) under its own key (`alias/autopilot/<env>/job-mail-copy`), one data key per message. It is
made by the mail service only while `JOB_MAIL_COPIES=1`, which nobody has set at the start; the bucket and key are
already in its environment, so the clean-up removes copies even when the switch goes off again.

**Turn it on** (Security reads the pull request first): set `JOB_MAIL_COPIES=1` in the mail service's environment and
deploy. Then send a message from an address of ours to a test person and open it in the app.

**Alarms** (all page): `JobMailCopyKeyOpenedByOther` (any role but the API opened the copy key),
`JobMailCopyKeyMadeByOther` (any role but the mail service made a key under it), `JobMailCopyKeyManyOpens` (the API
opened over 500 in an hour; the app itself limits a person to 120 an hour). A change to the copy bucket's policy,
lifecycle, encryption or public access block pages with the mail bucket's (`job-mail-path-changed`).

**What is never copied:** way 2 mail, anything that SES marked as spam or with a virus, held mail (except a rejection
kept for the summary, T-1016), and any message with a sign of a sign-in code or a reset link, whatever the classifier
called it (`looksLikeSignInMail`, packages/inbox/src/job-mail/copy.ts). A copy that fails never stops sorting or
forwarding; the message is simply without a copy.

**End of a copy:** the app refuses it 7 days after the message arrived. The hourly clean-up deletes the object and clears
the wrapped key 7 days after the copy was made (`copies=` in the `job mail tidied` line). A copy that cannot be deleted
is tried again the next hour and shows as `failed`. The bucket's rule (8 days) is only the backstop.

## 9. The two keys (T-1017)

- `job-mail-address-key` makes the hashes of addresses. It can never be replaced: closed addresses exist only as hashes under it. It is read by the gate, the mail sorter's execution role and the API's execution role, and by nobody else. The API holds it to make a person's address; only `apps/api/src/job-mail` gets it, as bytes. An alarm (`JobMailAddressKeyReadByOther`) pages when any other principal reads it. Treat that page as a leak: the key cannot be changed, so tell Security at once.
- `job-mail-message-key` makes the hashes of messages and senders (duplicates, the limit of one sender). Only the sorter reads it. If it leaks or must change, replace the secret and restart the mail service: counts start again, nothing else is lost.
- The API's address key is set together with `JOB_MAIL_DOMAIN`, or not at all. Without them the page "Address for employers" says "Not open yet".
- `job-mail-setup` (alias `alias/autopilot/<env>/job-mail-setup`) seals Gmail's confirmation code until the person is shown it once (T-1017, ADR-0043). The mail service may only make a data key under it (`JOB_MAIL_SETUP_KEY_ID`); the API may only open one for the purpose `job_mail_setup` (`KMS_MAIL_SETUP_KEY_ID`). Alarms `JobMailSetupKeyOpenedByOther`, `JobMailSetupKeyMadeByOther` and `JobMailSetupKeyManyOpens` page. Treat the first two as a leak of a person's code; the set-up window is 30 minutes and the row is purged within a day. Without the key in the mail service, the code is dropped and never kept.

## 10. Forwarding (T-1016)

The forwarder sends a copy of employers' replies to the person's own mailbox, from `replies@fwd.<mail domain>`. Design: docs/design/T-1016.md.

- **Before the first deploy, once:** put `fwd.<mail domain>` (DKIM on, MAIL FROM `bounce.fwd.`) in production access on SES, and make the tenant. CloudFormation has no resource for a tenant, so by hand, with the names the stack prints:
  - `aws sesv2 create-tenant --tenant-name autopilot-<env>-job-mail-forward`
  - `aws sesv2 create-tenant-resource-association --tenant-name autopilot-<env>-job-mail-forward --resource-arn <the identity arn of fwd.<mail domain>>`
  - the same with `--resource-arn <the configuration set arn autopilot-<env>-job-mail-forward>`
  - Check with `aws sesv2 list-tenant-resources --tenant-name ...`. The service refuses to start outside local development without `FWD_TENANT`.
- **Stop it at once:** `pnpm ops:switch on mail.forward.kill --staff <your staff id>`. The forwarder reads it before every send; while it is on, or unreadable, nothing is sent and every message waits in the bucket (21 days). `off` starts it again. The sorter and the notices go on.
- **Pages** (all on the platform topic):
  - `job-mail-forwarder-down`: no task for five minutes. Nothing is lost. Look at the service events and the `mail-forwarder` logs.
  - `job-mail-forward-events-dlq`: SES's word on a forward could not be read five times. Look at the queue and the logs. Until the word is read, the message stays `waiting`; after 26 hours without it, it is held as `unhandled` and the person can ask for it in the app.
  - `job-mail-forward-overdue`: a reply has waited over five minutes to be forwarded (the forwarder logs `forward overdue` with the seconds). `job-mail-forward-stalled`: no `forward tick` for five minutes. Look at the logs; the mail waits in the bucket.
  - `job-mail-forward-silent`: SES took a forward and said nothing for 26 hours. It is held as `unhandled` and shown in the app. Check the SES sending events for the tenant and the configuration set.
  - `JobMailTripKeyReadByOther`: something other than the sorter or the forwarder read `job-mail-trip-key`. The key only tells our own forwards from new mail; replace it by hand and restart both services (the forwards of the last 30 days then count as new mail once).
- **The suppression list:** the configuration set has none on purpose. A hard bounce of a person's mailbox is counted in our own table (two in a row pause it), so one refusal cannot stop our other mail.

### The bounce for a closed address (T-1016 section 8)

- When mail comes to an address that was given and then closed (a sixth one was made, or the account is gone), the gate stops it and, for plain mail only, asks for one bounce: DMARC passes, the envelope host is the `From` domain or below it, no `Auto-Submitted` other than `no`, no `Precedence` of `bulk`, `list` or `junk`, no `List-Id`. The ask is one row in `mail_bounce_asks` (SES's id, our closed address, a keyed hash of the sender), made by `app_mail_gate_bounce`. It carries no sender address.
- **Differs from the design; Security ruled yes:** the design put the ask on a queue. A row needs no new network path for the gate (an SQS endpoint in the VPC) and keeps the limits in one place, but it gives the gate's login a third function to run. Security ruled yes to the table (T-1016-T-1017-infra-review.md) with seven fixes, all in.
- The limits are in that function: one a day for each closed address and envelope host, 500 a day for all. Above them nothing is sent and the gate still stops the mail. The forwarder takes one ask at a time (`app_mail_bounce_next`), answers with SES `SendBounce` from `mailer-daemon@fwd.<mail domain>` ("This address is no longer in use. Please use another way to reach the applicant.") and ends the ask. An ask is due for 12 hours (SES takes the call for 24); the table forgets rows after 2 days.
- The gate says `closed` for 12 months after an address closed, also when only its hash is left (`mail_address_hashes.closed_at`). After that, and for an address we never gave, it says `unknown` and nobody hears anything.
- Gate log reasons `bounce_asked` and `bounce_failed` count the asks. A failed ask never changes the verdict.
- **Open row for the dev account:** whether SES lets us answer a message that our own receipt rule stopped is not documented. If it does not, no bounce goes and the asks end after 12 hours; the design's fallback (store the message for minutes and delete it unread) is not built.
- **Security's fixes (F1 to F7):** `mail.forward.kill` stops bounces too (read before each one; unreadable counts as on). Outside prod no bounce is sent unless `FWD_BOUNCE_TRIAL=1` is set for the dev-account trial. Only throttling is tried again (a timeout may already have sent one). `to_address` (S2, holds a name) is cleared when the ask ends and after 12 hours. The gate's function waits 250 ms at most for a lock (`lock_timeout`); the name is cleared after 12 hours by the gate's function as well as the forwarder's. The one-a-day limit counts our closed address plus the envelope host, not the envelope sender. The change alarm also watches the forward events topic. Gmail's confirmation needs DKIM and DMARC PASS, and mail from Google's sender is consumed before classifying on the application way too.
