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

## Amendment (T-203, 2026-12-20): resume import stages text under a per-import key

Resume import (T-203) runs on the general role, because it parses a hostile file and calls the model. It used to encrypt the extracted text with the user's DEK, which that role may not unwrap (above), so since T-701 the import has failed closed. The watchdog chose option b: a dedicated import key.

- **Key:** a single-purpose CMK, `alias/autopilot/<env>/import`, that rotates yearly.
- **Staging:** for each import the worker asks KMS for a fresh data key (`GenerateDataKey`) with the encryption context `{ purpose: resume_import, user_id, import_id }`. It encrypts the extracted text with that key (envelope algorithm 0x03, bound to the row like DEK ciphertext). It stores only the wrapped key, in `resume_imports.wrapped_key`, together with `staged_at`. The parse step unwraps that same key. The worker never sees the user's DEK.
- **Review view:** there is no promotion to the user's DEK and no long-term source view. During the 24-hour review the API unwraps the staging key to show a fact's source read-only, audits each view as `resume.source_view`, and never re-wraps the text. KMS runs between two short transactions; the second shows text only if the row still holds the key that was opened. Promoting would turn 24-hour staging into indefinite retention of raw resume text under a second key path.
- **Purge:** the staging transaction also enqueues `workflow.resume_import_purge`. That workflow sleeps until 24 hours after staging, then drops the text and its wrapped key. The facts keep their ids and provenance, and the source answers `expired` (not `not_found`), so the UI can say why the text is gone. Text older than 24 hours answers `expired` even before the purge runs.
- **IAM:** the general workers get `kms:GenerateDataKey` and `kms:Decrypt` on the import key. The API gets `kms:Decrypt` only. Every statement requires `purpose = resume_import` and the presence of `user_id` and `import_id` in the context. The privacy role gets nothing on the key. No role gains anything on the data key, and the infra policy test pins all of this. A CloudTrail alarm (`ImportKeyOtherCaller`) pages on `Decrypt` or `GenerateDataKey` by any caller other than the workers and API task roles, including identities with no role session.
- **Algorithm separation:** a staging ciphertext never opens with a user DEK, and a DEK ciphertext never opens with a staging key, because the algorithm id is part of the authenticated header.

The import itself stays off until the worker can read the stored file and reach the sandbox Lambda. That wiring is a separate change.

## Amendment (T-741, 2026-12-31): an experience note has a key of its own, made by the API

"Start without a resume" (T-741) keeps one draft of a person's own words for 24 hours at most (`experience_notes`). The words reach the API, and the general worker, which may not unwrap a user's DEK, must open them to call the model and write what it read. So the draft gets a key of its own, as an import does.

- **Key:** the same CMK as import keys, with the encryption context `{ purpose: experience_note, user_id, note_id }` (`NoteKeyService`, packages/crypto/src/note-key.ts). Only the wrapped form is stored, in `experience_notes.wrapped_key`. A note key cannot open an import, and an import key cannot open a note, because the purpose differs (KMS checks the whole context).
- **Who:** the API makes the key (`kms:GenerateDataKey`) and opens it (`kms:Decrypt`) to show the draft back, because it is the one that receives the words. The general workers get `kms:Decrypt` only, to open the key and write the reading. The worker builds the context from the row it loaded, never from the outbox payload. KMS is never called inside a database transaction.
- **IAM:** the API statement `NoteKeyMintAndOpen` and the worker statement `NoteKeyOpen` both require `purpose = experience_note`, the presence of `user_id` and `note_id`, and limit `kms:EncryptionContextKeys` to those three keys and `purpose`. The API still has no statement that mints an import key, and the existing import statements are unchanged. The privacy role gets nothing. The infra policy test pins all of this, and the `ImportKeyOtherCaller` alarm already counts the API and workers as known callers.
- **Purge:** `workflow.experience_note_purge` is queued in the transaction that inserts the row and deletes it 24 hours later; the retention rule is the second net. Deleting the draft, confirming it and deleting the account all delete the row, and with it the only copy of the wrapped key.
- **Export:** the two encrypted columns are listed as withheld (`staged_note_text`), like staged import text.

Design: docs/design/T-741.md (D4, D10).

## Amendment (T-969, 2026-12-31): the privacy role sends in-app applications

An application to an employer who uses the product goes from our database to theirs, with no browser and no form on another site. The send reads answers that are sealed with the user's DEK, so it runs where the unwrap grant is: the privacy role now also owns the topic `workflow.deliver_in_app` and the workflow `in_app.deliver`.

- **Still no hostile input.** The send parses no file and no page. It renders the resume from the draft the person approved, and it reads the form version the employer published, which passed our own schema and listing checks. An answer that is a file other than the resume is refused, so no upload is ever opened here.
- **Key:** a single-purpose CMK, `alias/autopilot/<env>/sharedcopies`, that rotates yearly. The employer's copy is encrypted under a fresh data key of its own, with the context `{ org_id, copy_id }`. The user's DEK never leaves the send, and shredding one copy does not touch another.
- **IAM:** `PrivacyWorkers` gets `kms:GenerateDataKey` on that key, only with both context entries, and nothing else. It cannot open a copy after it was made. No role may decrypt yet: the employer API gets its own grant with the screens that show a copy. The infra test "T-969" pins this, and the alarm `SharedCopiesKeyOtherCaller` pages on any use by another caller.
- **Alarm volume:** each send is one unwrap of a user's DEK, so `PrivacyWorkersDekUnwrap` (200 an hour) now counts sends as well. The threshold stays while in-app sends are limited to the pilot. Raise it from measured volume before the route opens to everyone.
