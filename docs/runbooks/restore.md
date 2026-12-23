# Database restore: re-apply completed deletions (T-210)

A restore from an RDS snapshot or point-in-time copy taken before an account deletion brings the deleted account back, including its wrapped data key (docs/design/T-210.md section 3.5). In the usual ordering the snapshot predates the completion too, so the restored `deletion_requests` row still says `scheduled` or `running`: the restored database cannot tell you who must be gone. The restored database must not take traffic until those accounts are deleted again.

## The deletion ledger

Every completed deletion writes `deletion-ledger/<userId>.json` (`{ userId, requestId, completedAt }`, ids and a time only) to the `Storage/DeletionLedger` bucket. The bucket has Object Lock in compliance mode (governance in dev) for `RETENTION.deletionLedgerDays` (40 days), longer than any RDS backup or point-in-time window (35 days at most), so every deletion a restore can undo is still in the ledger. Workers may only put; nobody can delete or shorten an entry. The `Storage/RestoreOperatorRole` (MFA required, one-hour sessions) may list and read it, nothing else.

## When

After every restore of the application database, in every environment. No exceptions: deletions must hold within 30 days (ADR-0016).

## Steps

1. Restore the snapshot to a new instance, and keep the API and workers pointed at the old one or scaled to zero.
2. Run migrations against the restored instance if it is behind main (`pnpm --filter @autopilot/db migrate`).
3. Assume the restore operator role (with MFA), then run the script with the worker role's connection string for the restored instance. The ledger is the primary source:

   ```sh
   DATABASE_URL=postgres://autopilot_worker@<restored-host>/<db> \
   DELETION_LEDGER_BUCKET=<Storage/DeletionLedger bucket name> \
   pnpm privacy:reapply-deletions [--source-database-url=postgres://autopilot_worker@<old-host>/<db>]
   ```

   Pass `--source-database-url` when the pre-restore primary still answers: its `completed` requests are added to the union. The script prints `{"checked", "sources": {"ledger", "restored", "source"}, "redeleted", "users", "rescheduled"}`. It is idempotent, so run it a second time and confirm `redeleted` is `0` and `rescheduled` is empty.

4. Only then switch traffic to the restored instance and start the workers. Requests listed in `rescheduled` were cut mid-run by the snapshot; the deletion scheduler re-runs their whole workflow (external hooks cancel Auto, sessions and provider accounts again). Within the hour, confirm none of them is still `scheduled` (step "Verify").

## What it does

- It unions three lists of deleted users: the ledger, `deletion_requests` rows with `status = 'completed'` in the restored database (under the `deletion_scheduler` scope), and the same rows in the optional source database.
- For each listed user that exists again, it destroys the wrapped data key, then in one transaction closes the user's open requests as `completed` (inserting the ledger's request row if the restore predates it, so the 3-year proof survives), writes a `data.delete` audit event with no subject user, and deletes the `users` row. The foreign-key cascade removes everything the user owned.
- Requests still `running` afterwards belong to users in no list: it sets them back to `scheduled`.
- It does not touch S3 user objects: object deletions are not undone by a database restore.
- `--no-ledger` exists only for local runs; never use it against a restored production database.

## Verify

Run as the migrator on the restored instance:

- `SELECT count(*) FROM users u JOIN deletion_requests d ON d.user_id = u.id AND d.status = 'completed'` returns 0.
- Every ledger id is absent from `users`: list the ids with `aws s3api list-objects-v2 --bucket <ledger> --prefix deletion-ledger/ --query 'Contents[].Key' --output text | tr '\t' '\n' | sed 's#deletion-ledger/##; s#\.json##'`, then `SELECT count(*) FROM users WHERE id = ANY('{<ids>}'::uuid[])` returns 0.
- An hour after traffic moves, `SELECT id FROM deletion_requests WHERE status IN ('scheduled', 'running') AND scheduled_for::timestamptz < now() - interval '1 hour'` returns no rows. If one remains, its workflow id was already used before the restore; start it again from the workers shell with `runAccountDeletion` for that request.
- The tests are `apps/workers/src/privacy/reapply.int.test.ts` (both orderings) and `apps/workers/src/privacy/ledger.test.ts`; the bucket and role are checked in `infra/test/policy.test.ts`.

## Audit export (CO-20)

`audit_events` and `staff_audit_events` are also copied, every five minutes, to the `AuditExport` bucket (Object Lock, SSE-KMS under the `AuditExport` key). A restore from backup can lose recent audit rows from the database; the copy is where to find them. Design: `docs/design/CO-20.md`.

- Objects: `audit/YYYY/MM/DD/<seq>-<sha16>.jsonl.gz` and `staff-audit/...`. The first line of each is a header with `seq`, `count`, the first and last row and `prev_sha256`, the SHA-256 of the previous object's uncompressed text. Verify the chain by walking `seq` upward and checking each header against the hash of the object before it. A gap or mismatch means an object was deleted or replaced.
- Access: assume `AuditVerifierRole` (MFA required, one hour). It can list, read and decrypt this bucket only. Nothing can delete or overwrite an object before its lock ends; nobody can bypass the retention.
- User ids are pseudonyms (`u_` plus 32 hex), computed in the database from a per-user salt that is deleted with the account. To find one user's rows, recompute the pseudonym in the database for a user that still exists; for a deleted account it cannot be recomputed, by design.
- After a restore: the cursor is restored with the database and points at a position the export has already passed. Rows written between the restore point and the failure are in the bucket but not in the database; nothing re-imports them. The export resumes from the restored cursor and writes the same rows again under the next `seq`; deduplicate by row `id` when reading.
- Alarms: `audit-export-lag-*` (more than 15 minutes late, or not running), `audit-export-failed`, `audit-export-gap-*` (the daily check found a day with more rows in the table than were exported: a row committed after the lag window; find it by comparing ids for that day), `AuditExportKeyOtherCaller` (any use of the key other than the workers and the verifier).
