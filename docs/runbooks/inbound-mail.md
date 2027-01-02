# Runbook: employers' replies to our addresses (T-1014)

What this stands up: a mail domain that employers write to, a gate that decides whether a message may be stored, an encrypted bucket and a queue. Design: `docs/design/T-1013.md`. The stack is `Autopilot-<env>-job-mail`. It exists only where the environment names a job mail domain, and it receives nothing until step 4 below.

Two kinds of address, on two hosts, so that SES keeps them apart before any code of ours runs:

| Host          | Who writes there                                  | Prefix         | Backstop |
| ------------- | ------------------------------------------------- | -------------- | -------- |
| `<domain>`    | employers (way 1). Ours is the **only** copy      | `application/` | 21 days  |
| `in.<domain>` | the person's own rule, which sends a copy (way 2) | `forwarding/`  | 7 days   |

**What is not there yet.** The gate's database login and its two functions come with T-1014 part 2, the sorter and the test message with part 3, limits and the pause with part 4, forwarding with T-1016. Do not do step 4 before part 3 is deployed: nothing would read the queue. Before step 4 in production these must be there too (Security, on #995), and T-1014 part 5 brings them:

- time for the gate's first message after a quiet hour, which has to join the network, read the key and log in;
- pages for a changed receipt rule, subscription, bucket policy or record of the zone, the MX above all;
- an alarm for an event the gate cannot read;
- a mail domain that cannot sign mail.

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

It depends on the platform stack and never the reverse. The pipeline does not deploy it. After it is up, set the repository variable `AWS_<ENV>_JOB_MAIL_DOMAIN` (deploy.md, Configuration). Then set the output `NameServers` at the registrar and wait until SES shows the identity as verified.

DNSSEC: when the zone answers from the new name servers, take the DS record from the Route 53 console (hosted zone, "DNSSEC signing", "Establish chain of trust") and add it at the registrar. A wrong DS record makes the domain unreachable, so check with `dig +dnssec MX <domain> @8.8.8.8` within the hour.

**Last, in production, once that answer is right:** attach `infra/org/job-mail-domain.scp.json` from the management account, as in infra.md, "Organization SCP". It denies everyone giving up the domain, its zone, its DNSSEC or its contact, and changing the key of section 3. No role is spared, because an administrator could make one with that name. On the rare day a change is needed, detach the policy in the management account, make the change, and attach it again the same day.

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

| Question                                                                   | Answer      |
| -------------------------------------------------------------------------- | ----------- |
| The gate throws. Does SES store the message, drop it or try again?         | not yet run |
| The gate runs out of time (10 seconds)                                     | not yet run |
| The gate is switched off (`put-function-concurrency` 0)                    | not yet run |
| The envelope sender of a copy that a Gmail rule forwards                   | not yet run |
| The same from Outlook.com                                                  | not yet run |
| Is SPF `PASS` in SES's verdict for both?                                   | not yet run |
| Does the employer's DKIM signature survive in both? Count 20 messages each | not yet run |

**No address may pause by itself before the three rows about the envelope are filled in** (T-1013 section 7). The gate counts drops from the first day, and nothing acts on them.

## 6. Alarms

- **`autopilot-<env>-job-mail-oldest`** (over 5 minutes): the sorter is down or behind. Look at the mail workers' service first. No way 1 message is lost for 21 days.
- **`autopilot-<env>-job-mail-dlq`**: a message failed five times. It is still in the bucket. Find the cause in the sorter's log (it names the SES message id, never the sender), fix it, then `aws sqs start-message-move-task --source-arn <dlq arn>`. The queue keeps the announcement for 7 days.
- **`autopilot-<env>-job-mail-gate-errors`**: the gate failed or found no free instance. What SES did with the mail stands in section 5.
- **`autopilot-<env>-job-mail-gate-slow`** and **`-gate-blind`**: the database is slow or away. Application mail goes through, forwarded copies are stopped, and the people have the originals. Fix the database.
- **`autopilot-<env>-job-mail-unknown`** (over 2,000 in an hour): someone may be trying out addresses. SES can block a server by IP (`create-receipt-filter`). We never answer such mail.
- **`autopilot-<env>-mail-domain-refused`** (in the platform stack): three employers in a day refused our mail domain on their form for the first time. Those people were sent with their own address, so nothing was lost, but we see no replies there. Check the domain on the usual block lists and look at `SELECT b.ats, b.slug FROM mail_address_refusals r JOIN company_boards b ON b.id = r.board_id WHERE r.way = 'application'`. Once the cause is gone, a migration deletes the rows; until then those boards get the plain address at once.
- **`autopilot-<env>-JobMailKeyUsedByOther`**: something other than the two mail services opened mail or tried to. Treat it as an incident (incident-response.md). Reading a person's mail by hand is not allowed, also not to help them.
