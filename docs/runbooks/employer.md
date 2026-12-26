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
   - Deploy. The platform stack adds the roles, security groups, the `autopilot-<env>-employer` cache user and the WAF rule, and the services stack starts both services.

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
- **To take the employer product down without touching candidates**, set the `employer-web` and `employer-api` desired counts to 0. To remove them, unset `<env>EmployerWorkosClientId` and deploy.

## Domain verification worker (T-966 part 2)

- **What it is.** `runVerifier` (apps/workers/src/verifier) checks every claim that has not been checked in 24 hours, as `autopilot_verifier_login`. It holds no employer or candidate grant. Scheduling and the login's service are deployed with the worker (infra); until then nothing runs it.
- **Who did it.** A verifier audit row has no employer user. Its `trace_id` is the worker's trace id for that pass: find the pass in the logs and traces with that id. Actions: `verification.verified`, `.review`, `.disputed`, `.rechecked`, `.recheck_failed`, `.lapsed`, `.restored`, `.expired`.
- **Lapse.** Three failed checks at least 24 hours apart lapse a claim; a changed RDAP registrant or creation date lapses it at once. A timeout or resolver error counts as nothing. When an organisation's last verified claim lapses its status becomes `lapsed` in the same transaction. A pass on the same token restores a lapsed claim, except after a registrant change, which needs a person.
- **RDAP.** Only the hosts in `apps/workers/src/verifier/rdap-bootstrap.ts` (a checked-in seed of the IANA file; refresh it in a reviewed change, and add any new host to `WORKER_EGRESS_HOSTS` through `RDAP_HOSTS`). A suffix with no entry has no RDAP and the claim gets the `new_domain` flag.
