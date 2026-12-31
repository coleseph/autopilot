# Database identity: IAM logins, TLS, DBOS schema (T-702 part 2)

Every service connects to RDS as its own login role with a 15-minute IAM token instead of a password.
Design: docs/design/T-702.md section 6.

| Service           | Login role                  | Group role it inherits                                                     |
| ----------------- | --------------------------- | -------------------------------------------------------------------------- |
| api               | `autopilot_app_login`       | `autopilot_app`                                                            |
| workers (general) | `autopilot_worker_login`    | `autopilot_worker`                                                         |
| workers (privacy) | `autopilot_privacy_login`   | `autopilot_worker`                                                         |
| workers (gmail)   | `autopilot_gmail_login`     | `autopilot_gmail` (and `autopilot_worker` until the CO-28 contract step)   |
| workers (crawl)   | `autopilot_crawl_login`     | `autopilot_worker` (a narrow group is a follow-up, docs/runbooks/crawl.md) |
| job mail gate     | `autopilot_mail_gate_login` | `autopilot_mail_gate` (two functions, no table; T-1014)                    |
| mail service      | `autopilot_mail_login`      | `autopilot_mail` (the sorter's few tables, the person's own rows; T-1014)  |
| admin             | `autopilot_support_login`   | `autopilot_support`                                                        |
| migrate task      | `autopilot_migrator_login`  | `autopilot_migrator`                                                       |

The api, general, privacy and admin logins are created by migration 0057, and the gmail login by the
CO-18 migration (`co18_gmail_login`) and the crawl login by migration 0113 (T-950), and the login of the
job mail gate by `t1014_mail_addresses`, and that of the mail service by `t1014_job_mail`; each is given `rds_iam` where that role exists. The migrator
login is created once by hand.

## The Gmail group role (CO-28)

`autopilot_gmail` (migration `co28_gmail_group`) holds only what the Gmail fleet uses: the Gmail
worker's four tables, the generic loop's outbox claim, job leases, audit insert and per-user ledger,
and EXECUTE on nine definer functions (due syncs, worker slots, the per-user budget). Every table it
touches has a parallel `<name>_gmail` policy, because RLS policies name roles. The exact list is the
allowlist in `packages/db/src/gmail-group.int.test.ts`: a grant, policy or membership added later fails
that test until it is listed with its reason.

The Gmail service runs its system and user transactions as `autopilot_gmail` (`createDataAccess`
options `systemRole` and `userRole`, set for `WORKER_ROLE=gmail`). A worker login cannot `SET ROLE
autopilot_app`, so the Gmail worker's per-user budget and ledger run as `autopilot_gmail` too. DBOS
reaches its `dbos` schema through the login's own membership, so the migrate task runs `DBOS.migrate`
for `autopilot_gmail` as well as `autopilot_worker`.

Expand and contract. This step (expand) creates the role and adds the login to it while the login keeps
`autopilot_worker`. The contract migration, after this has deployed and the Gmail fleet has run on it,
drops `autopilot_worker` from the login (`REVOKE autopilot_worker FROM autopilot_gmail_login`), and the
membership test above changes to `autopilot_gmail` only.

## Service settings

`DB_IAM_AUTH=1`, `AWS_REGION`, and a `DATABASE_URL` with the login as user and **no password**
(`postgres://autopilot_app_login@<rds-host>:5432/autopilot`). `DB_SSL_CA_FILE` defaults to
`/app/certs/rds-global-bundle.pem`, baked into the image from `deploy/certs/`. A service refuses to boot
if the file is missing or holds no certificate: it never falls back to an unverified connection.

The CA bundle comes from `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`. The copy in
the repo has SHA-256 `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`. To refresh it,
download, compare with AWS's published list, replace the file and update this hash in the same PR.

## One-time bootstrap (operator, once per environment)

1. `DATABASE_URL=<RDS master URL> pnpm ops:db-bootstrap` (it verifies TLS against `deploy/certs/` or
   `DB_SSL_CA_FILE`). It creates `autopilot_migrator_login` and, as the master, the `vector` and `pg_trgm`
   extensions, so the migrator never needs `rds_superuser` (it is never granted, and a test asserts
   the bootstrap never mentions it). It grants `rds_iam` to the migrator WITH ADMIN OPTION, which is what
   lets migration 0057 grant `rds_iam` to the service logins; on PG16 `CREATEROLE` alone cannot grant a
   role it has no admin right on. The group roles the migrations create are administered by the
   migrator because it created them.
2. Objects a login creates are owned by that login, not by its group role. Migrations therefore grant
   explicitly (they already do); never rely on default privileges for a table a migration creates.

## Migrate task and the DBOS schema

The IAM token never appears in a URL, a log or an error: DBOS accepts only a URL, so the URL carries no
password and the token is passed in `PGPASSWORD` for the duration of that one call (test: a sentinel token
must appear in no output when the DBOS step fails).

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
