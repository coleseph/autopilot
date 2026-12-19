# Database restore: re-apply completed deletions (T-210)

A restore from an RDS snapshot or point-in-time copy taken before an account deletion brings the deleted account back, including its wrapped data key (docs/design/T-210.md section 3.5). The restored database must not take traffic until those accounts are deleted again.

## When

After every restore of the application database, in every environment. No exceptions: backups are kept for 30 days (T-006), and deletions must hold within 30 days (ADR-0016).

## Steps

1. Restore the snapshot to a new instance, and keep the API and workers pointed at the old one or scaled to zero.
2. Run migrations against the restored instance if it is behind main (`pnpm --filter @autopilot/db migrate`).
3. With the worker role's connection string for the restored instance:

   ```sh
   DATABASE_URL=postgres://autopilot_worker@<restored-host>/<db> pnpm privacy:reapply-deletions
   ```

   It prints `{"checked": n, "redeleted": m, "users": [...]}`. It is idempotent, so run it a second time and confirm `redeleted` is `0`.

4. Only then switch traffic to the restored instance.

## What it does

- It lists every `deletion_requests` row with `status = 'completed'` under the `deletion_scheduler` scope. Those rows are the deletion proof, kept for 3 years, so a restore cannot lose a deletion that happened after the snapshot unless the proof row was also lost. If the restore point is older than the proof row, take the list of deleted user ids from the `account.delete.complete` audit events in the current database and re-run the deletion for those ids with this script's function.
- For each user that exists again, it destroys the wrapped data key, writes a `data.delete` audit event with no subject user, and deletes the `users` row. The foreign-key cascade removes everything the user owned.
- It does not touch S3: object deletions are not undone by a database restore.

## Verify

- Run `SELECT count(*) FROM users u JOIN deletion_requests d ON d.user_id = u.id AND d.status = 'completed'` as the migrator. It returns 0.
- The test is `apps/workers/src/privacy/reapply.int.test.ts`.
