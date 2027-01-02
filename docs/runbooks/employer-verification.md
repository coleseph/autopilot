# Employer verification (T-966)

Design: docs/design/T-966.md. This page is for the person running or debugging the verifier. Part 2 built the checks and the store; the service that runs them on a schedule is the deploy wiring listed at the end.

## What runs

`runVerifierTick` (apps/workers/src/employer-verification/tick.ts) looks at every claim that is due:

| Claim status          | Looked at                           | What a pass does                       | What a failure does                                    |
| --------------------- | ----------------------------------- | -------------------------------------- | ------------------------------------------------------ |
| `pending` or `review` | every 15 minutes until `expires_at` | verifies, sends to review, or disputes | stays as it is; `controlCode` says why                 |
| `verified`            | once a day                          | resets `fail_count`                    | counts at most once per 24 h; the 3rd lapses the claim |
| `lapsed`              | once a day                          | restores it, only on the same token    | looked at again tomorrow                               |

- **E2 control.** DNS TXT at `_autopilot-verify.<domain>` or `https://<domain>/.well-known/autopilot-verify.txt`, holding `autopilot-verify=<token>`. The token is 52 base32 characters; only `sha256(token)` (hex of the UTF-8 string) is stored, so the check finds any token and compares hashes.
- **E3 business record.** A live board of a known company whose `companies.domain` is the claimed domain.
- **E1 work e-mail.** Judged when the claim is made (part 3), because the verifier holds no grant on employer users. The claim route stores `evidence.workEmail` as the result code of `checkWorkEmail` (`ok`, `free_mail`, `wrong_domain`, `email_not_verified`, `malformed`). A claim with none stored counts as `wrong_domain`.
- **RDAP.** Registration date (under 180 days, or unreadable, is `new_domain`) and a fingerprint of date plus registrant. A different fingerprint on a verified claim lapses it at once.

## Reading a claim

- `employer_domain_claims.evidence` holds only booleans and codes: `control`, `controlCode`, `business`, `rdap` (`ok` or `unavailable`), `rdapFingerprint`, and `lapse` after an immediate lapse. No address, DNS answer or file body is stored.
- Every change writes a `verification.*` row to `employer_audit_events` with no employer user. **The actor is the worker**: use the row's `trace_id` to find the worker's span (the tick's trace) and its logs, and `subject_id` for the claim. Actions: `verified`, `review`, `pending`, `disputed`, `expired`, `recheck_passed`, `recheck_failed`, `lapsed`, `restored`.
- An organisation is `verified` only while it holds a verified claim; the status changes in the same transaction as the claim.

## The fetch

The file check uses the T-301 safe fetcher, narrowed: https only; each hop resolves once, refuses any non-public answer and connects to that address; redirects only to hosts on the claimed domain (whole labels, after IDNA), at most 2; body at most 1 KiB; 5-second deadline. A refusal is `controlCode: refused`, a timeout or network error `unreachable`.

## RDAP hosts

`apps/workers/src/employer-verification/rdap-bootstrap.ts` is in the shape of IANA's `dns.json`. Only the hosts it names are contacted, they are listed by name in `WORKER_EGRESS_HOSTS`, and the claimed domain is only a path parameter. A top-level domain that is not in the file has no RDAP answer, so its claims get the `new_domain` flag and go to a person.

**The file is a seed.** Before the first deploy, and every quarter, replace its `services` with the current list from <https://data.iana.org/rdap/dns.json> (keep the `https://` entries, one per top-level domain). The unit test checks that every host is https and named.

## Where the checks run

`apps/workers/src/employer-main.ts` is the employer worker, `employer.js` in the workers image. It is a process of its own, because the verifier connects as `autopilot_verifier_login` and that login may not open the job engine's tables. It has two loops:

- the company checks above, every 15 minutes
- the checks between "published" and "listed" (T-968), every 15 seconds, as `autopilot_listing_login`, only with `EMPLOYER_LISTING=1`

Leave `EMPLOYER_LISTING` unset until candidates can apply to a listed job in the app (T-969). Published jobs then wait in "checking", and nothing is lost.

It needs `VERIFIER_DATABASE_URL` and `LISTING_DATABASE_URL`, both through IAM database authentication (docs/runbooks/db-iam.md), `WEB_ORIGIN` for its user agent, and for listing the Voyage key with `LLM_MODE=live`. It refuses `DATABASE_URL`, `DBOS_DATABASE_URL` and the Anthropic key. Outside prod it may contact the RDAP hosts and no claimed domain.

On AWS it is the service `employer-worker` (docs/runbooks/infra.md, "Employer worker"), built with the employer services. It may open port 443 to any address, because a claimed domain can be anywhere; the page fetcher refuses private addresses itself.

Part 3 added the router's verified-organisation check (`requiresVerifiedOrg`, 403 `org_unverified`, refused at registration when an organisation route does not state it). Part 3b adds the claim routes and the "Verify your company" page (criterion T-966 AC 5). The dispute definer is part 3b or 4, and the candidate notice on lapse is T-969 AC 7 (it needs the candidate-to-job link).
