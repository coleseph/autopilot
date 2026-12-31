# Employer services (T-965)

The employer product runs as two services of its own, next to the candidate ones (docs/design/T-965.md D1, D6):

- `employer-web` (apps/employer) serves `employers.<domain>`.
- `employer-api` is the api image's `employer.js`. Only `employer-web` can reach it, inside the cluster; it has no public route.

It connects to the database as `autopilot_employer_login`, which can only become `autopilot_employer` and has no grant on any candidate table. Nothing is built until `<env>EmployerWorkosClientId` is set.

## Steps only cole can do

Do these once per environment, staging first. Nothing is deployed until step 4.

1. **WorkOS: a second AuthKit client.** In the WorkOS dashboard, create a new application (client) for employers. Do not reuse the candidate one.
   - Add the redirect URI `https://employers.<domain>/auth/callback`. The employer API checks that sign-in comes back to this exact address.
   - Note the client id (`client_…`). It is not a secret.
   - A new cookie password is generated in step 3, not taken from the candidate client.
2. **DNS and certificate.**
   - Point `employers.<domain>` at the public load balancer, the same one `app.` and `api.` use.
   - The public certificate (`<env>CertificateArn`) must cover `employers.<domain>`. A `*.<domain>` certificate already does. Otherwise reissue it with that name added.
3. **Secrets.** Put two secrets in Secrets Manager (they are created empty by the platform stack). Each value is JSON, and each key is the variable it provides. Every value is new: never copy one from `api-auth-keys`, `kv-key-secret` or `client-assertion-key`. The employer API refuses to start if `EMPLOYER_CLIENT_ASSERTION_KEYS` equals the candidate key it can see.
   - `autopilot/<env>/employer-auth-keys`:
     - `EMPLOYER_WORKOS_API_KEY`: the WorkOS API key (the same account key the candidate API uses);
     - `EMPLOYER_AUTH_KEY`: `openssl rand -base64 48`;
     - `EMPLOYER_WORKOS_COOKIE_PASSWORD`: `openssl rand -base64 48`;
     - `KV_KEY_SECRET`: `openssl rand -base64 48`.
   - `autopilot/<env>/employer-client-assertion-key`: `{"EMPLOYER_CLIENT_ASSERTION_KEYS":"1:<openssl rand -base64 32>"}`.
4. **Turn it on.**
   - Set the repository variable or CDK context `<env>EmployerWorkosClientId=client_…`.
   - Deploy. The platform stack adds the roles, security groups, the `autopilot-<env>-employer` cache user and the WAF rule, and the services stack starts both services and the `employer-worker`.

## Before the first job is listed

- A lawyer reads the blocked-question register (`packages/intents/src/employer/question-rules.ts`) and the voluntary self-ID wording (`packages/intents/src/employer/self-id.ts`; T-968 review condition 8). The dates go into `docs/legal/review.json` as `employer-question-register` and `employer-self-id-wording`. Until then the worker that lists jobs is not started: published jobs wait as "being checked".

## Jobs waiting for our team

The listing worker checks every published job (docs/design/T-968.md D9) and holds the ones a person has to see. Codes in `employer_jobs.hold_codes`:

| Code                       | Means                                                                                                    | Staff may let it through |
| -------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------ |
| `blocked_question`         | a question, or its rewording, that the register refuses                                                  | no                       |
| `flag_without_reason`      | a question that needs a reason and has none                                                              | no                       |
| `form_mismatch`            | the stored form is not one our compiler made; look for tampering                                         | no                       |
| `near_blocked_question`    | a question close to a refused one                                                                        | yes                      |
| `description_asks_blocked` | the job text asks for something a form may not ask                                                       | yes                      |
| `scam_score`               | the scam score is at the limit; `hold_findings` names the signals                                        | yes                      |
| `company_name_in_use`      | another company has this name and nobody has this domain; an impostor would lead that company's postings | yes                      |

An administrator decides on the support console, page `/job-checks`, with a security key touch and a reason from the list. "Let it through" runs every check once more with the listed codes allowed for that text and form only. "Send it back" makes the job a draft, and the employer sees the codes. Both are in the staff audit (`employer_job.clear`, `employer_job.send_back`) and in the organisation's own record.

A held job's public copy is closed at once. If jobs stay in `checking`, look at the `employer.listing_checks` counter: `error` usually means the embedding provider is down, and those jobs are tried again every two minutes.

## Checks after the first deploy

- `https://employers.<domain>/healthz` answers 200.
- `https://api.<domain>/v1/employer/me` answers 404, because the candidate API serves no employer route. Nothing outside the cluster can reach `employer-api.autopilot.internal`.
- Sign in as a test employer. The browser gets only `__Host-ape_*` cookies, and the candidate app's cookies are untouched.
- The employer API's log group shows `ENV=staging` (or `prod`), and no `client_assertion_rejected` warnings while you sign in.

## Rotation

- **`employer-client-assertion-key`.** Rotate it in three deploys, as for `client-assertion-key` (docs/runbooks/infra.md):
  1. Set `1:<old>,2:<new>`.
  2. Set `2:<new>,1:<old>`.
  3. Drop `1:`, at least 5 minutes after step 2.
- **`EMPLOYER_AUTH_KEY`.** Rotating it signs every employer out.
- **`EMPLOYER_WORKOS_COOKIE_PASSWORD`.** Rotating it ends sign-ins that are in progress.
- **`KV_KEY_SECRET`.** Rotating it resets the employer rate-limit counters.

## If something is wrong

- **The employer web answers 500 on every page, including `/healthz`.** Its boot check failed. The usual cause is that `EMPLOYER_CLIENT_ASSERTION_KEYS` is missing or malformed. ECS replaces the tasks and the circuit breaker rolls the deploy back.
- **The employer API exits 78.** A setting is missing or refused. The log line names the variables, never the values.
- **To take the employer product down without touching candidates**, set the `employer-web`, `employer-api` and `employer-worker` desired counts to 0. To remove them, unset `<env>EmployerWorkosClientId` and deploy.

## Test organisations and the environment record

Outside production, an application sent in the app reaches only a test organisation. In production, a test organisation receives only from the pilot owner's account (T-969 D9). Two things decide this in the database:

- **The environment.** Every run of the migrate task records its own `AUTOPILOT_ENV` (`app_set_deploy_env`). After you restore a staging database from a production snapshot, run the migrate task before any service starts, so that the database says `staging` again. A database with no record counts as not production, so real organisations receive nothing.
- **The test mark.** Staff set `employer_orgs.is_test` through `app_set_org_test`, which audits it as `employer_org.test_changed`. There is no console page for it yet.
