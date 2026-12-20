# Database identity: IAM logins, TLS, DBOS schema (T-702 part 2)

Every service connects to RDS as its own login role with a 15-minute IAM token instead of a password.
Design: docs/design/T-702.md section 6.

| Service           | Login role                 | Group role it inherits |
| ----------------- | -------------------------- | ---------------------- |
| api               | `autopilot_app_login`      | `autopilot_app`        |
| workers (general) | `autopilot_worker_login`   | `autopilot_worker`     |
| workers (privacy) | `autopilot_privacy_login`  | `autopilot_worker`     |
| admin             | `autopilot_support_login`  | `autopilot_support`    |
| migrate task      | `autopilot_migrator_login` | `autopilot_migrator`   |

The first four are created by migration 0053 (and given `rds_iam` where that role exists). The migrator
login is created once by hand.

## Service settings

`DB_IAM_AUTH=1`, `AWS_REGION`, and a `DATABASE_URL` with the login as user and **no password**
(`postgres://autopilot_app_login@<rds-host>:5432/autopilot`). `DB_SSL_CA_FILE` defaults to
`/app/certs/rds-global-bundle.pem`, baked into the image from `deploy/certs/`. A service refuses to boot
if the file is missing or holds no certificate: it never falls back to an unverified connection.

The CA bundle comes from `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`. The copy in
the repo has SHA-256 `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`. To refresh it,
download, compare with AWS's published list, replace the file and update this hash in the same PR.

## One-time bootstrap (operator, once per environment)

1. `DATABASE_URL=<RDS master URL> pnpm ops:db-bootstrap` creates `autopilot_migrator_login`.
2. Objects a login creates are owned by that login, not by its group role. Migrations therefore grant
   explicitly (they already do); never rely on default privileges for a table a migration creates.
3. After the first migrate run succeeds, `REVOKE rds_superuser FROM autopilot_migrator_login;` The
   extensions are in place and later migrations do not need it.

## Migrate task and the DBOS schema

`node migrate.js` applies the drizzle migrations, then runs `DBOS.migrate(url, { applicationRole:
'autopilot_worker' })`, which creates or upgrades the `dbos` schema and grants the worker role the access
it needs. Deployed workers start with `runMigrations: false`, so launch only checks the schema and no
service runs DDL. Before this, two worker services starting on an empty `dbos` schema both tried to
create it and deadlocked.

Check on a fresh database: `apps/api/src/migrate-dbos.int.test.ts` (schema created, idempotent, worker
role has DML but no CREATE). On a new environment, after the first migrate task: connect as
`autopilot_worker_login` and `SELECT count(*) FROM dbos.workflow_status;`.

## Not verified without an AWS account

Token signing against a real RDS endpoint, and verify-full against the real certificate chain, are
covered by unit tests with a stub token function only. Run the first deploy to staging and watch the
migrate task's log before the services start.
