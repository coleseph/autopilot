# ADR-0026 — DEK unwrap moves to a privacy-only worker service

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** lane O3 (T-510 design section 7a, gate G11), watchdog Opus review
- **Source:** T-510 part 3b; supersedes ADR-0024 (takes its option 2)

## Context

ADR-0024 gave the general workers role `kms:Decrypt` on user DEKs so the data export could run. The same fleet parses hostile input: inbound email (T-502, T-504), crawled company pages (T-604) and ATS forms. A parser bug there would sit next to the power to unwrap any user's DEK. The watchdog's review of #145 asked for the split before launch, and T-510 made it gate G11.

## Options

1. Keep ADR-0024: one workers role with the grant, plus the decrypt alarm.
2. Run the same `apps/workers` image as a second ECS service, `WORKER_ROLE=privacy`, with its own task role `PrivacyWorkers` that alone holds the grant.
3. A separate privacy package and image.

## Decision

Option 2.

- **Infra.** `Compute` gets a third service, `privacyWorkers`, with its own task role, security group and log group. `PrivacyWorkers` holds `EnvelopeKeysUnwrapOnly` (unchanged from ADR-0024), `ExportObjectsDelete`, `DeletionLedgerPut`, documents get and put, and the objects key through S3 for documents and the ledger. The general `Workers` role loses all three statements and the ledger key use. Three `KeyUseAlarm`s watch the data key: `PrivacyWorkersDekUnwrap` (volume, 200 an hour), `WorkersDekUnwrap` (any Decrypt by the general role, threshold 1, since it holds no grant) and `DataKeyDecryptDenied` (any AccessDenied `kms:Decrypt` in the account, since CloudTrail can omit the resource on IAM denials; a probe signal).
- **Code.** `apps/workers/src/workflows/roles.ts`: `workerRoleFromEnv` reads `WORKER_ROLE` with no default; `handlersForRole` refuses a handler map that strays outside the role. Because `drainOutboxOnce` claims only the topics it has handlers for, that map is the topic allow-list. The privacy role owns `workflow.export` and `workflow.export_download_cleanup`; the general role owns every other topic. `workflowAllowed` keeps `account.deletion` and `privacy.*` workflows on the privacy role. Each role launches DBOS with its own executor id (`executorIdFor`), so neither service recovers the other's workflows.

## Consequences

- A compromised general worker can no longer unwrap DEKs, delete export objects or write the deletion ledger. The infra test "G11: the general workers role holds no data key statement" pins this.
- The privacy service runs no parser of hostile input. Its exposure is the export and deletion code, which reads only our own rows and objects.
- `notify.export_ready` stays on the general role: it needs no key.
- `workflow.agent_run` (T-604, the `agent.run` workflow) is on the general role: the outreach crawl parses hostile company pages, so it must never run where a DEK can be unwrapped. It starts only from the user's own request (TM-INB-04); the compose test pins the topic to the general role.
- One more Fargate service to run. The ECS service and task definitions arrive with the composition root (T-409 and the first deploy); `docs/runbooks/infra.md` lists the env vars.
- When the S3 object eraser for account deletion is wired, its `s3:ListBucket` and per-user-prefix `s3:DeleteObject` grants go on `PrivacyWorkers`, never on `Workers`.

## Unblocks

T-510 gate G11.

## Refinement (T-508, 2026-12-19): Stripe secrets by role

Account deletion runs on the privacy role (`workflowAllowed` keeps `account.deletion` there), so the `stripe.cancel` deletion hook runs on `PrivacyWorkers` and that role needs the Stripe API key. Each Stripe secret goes only to the roles below:

| Secret                    | api                             | workers                                | privacyWorkers                    |
| ------------------------- | ------------------------------- | -------------------------------------- | --------------------------------- |
| `stripe-secret-key`       | yes (Checkout, Customer Portal) | yes (`billing.sync`, meter, reconcile) | yes (`stripe.cancel` at deletion) |
| `stripe-webhook-secret`   | yes (webhook verification)      | no                                     | no                                |
| `stripe-billing-hmac-key` | no                              | yes (card fingerprint HMAC)            | no                                |

The privacy role uses the key only to list and cancel subscriptions. It never sees card data or `K_billing`. Each service has its own ECS execution role (`Compute/<Service>ExecutionRole`) that can read only the secrets in its column. The map is `SECRETS_BY_SERVICE` in infra/src/constructs/compute.ts, which also covers the non-Stripe secrets, and the infra policy test "each execution role injects only its own secrets" pins it (T-508 part 3c).

## Amendment (T-717, 2026-12-19): push secrets use a dedicated notify key

T-717 needs the web-push auth secret in clear when the general workers send a push. That role holds no data-key grant (above), and `WorkersDekUnwrap` treats any Decrypt as an incident, so the secret is not wrapped with the user's DEK. It is encrypted under a single-purpose `notify` KMS key instead:

- The API key policy allows only `kms:Encrypt`, and the workers role only `kms:Decrypt`. Both are conditioned on `kms:EncryptionContext:purpose = push`, and the context also carries `user_id` and `subscription_id`, so a ciphertext cannot be moved to another subscription.
- Only the notify job decrypts: the grant is narrowed by `kms:ViaService` or the caller's role session if the task role is shared, and a CloudTrail alarm fires on any other caller.
- No role gains anything on the data key. The G11 test "the general workers role holds no data key statement" still holds.

Design: docs/design/T-717.md (§1 decision 2, §4).
