# Support console process (apps/admin) (T-701)

How the support console starts, what it needs, and how it stops. Staff bootstrap and WorkOS checks are in [admin-staging.md](admin-staging.md).

## Start

`pnpm build:apps` bundles the console to `apps/admin/dist/main.js` (static files come from `apps/admin/public`). Start it with `node apps/admin/dist/main.js`. It reads environment variables only.

## Variables

Required everywhere: `ADMIN_ORIGIN`, `STAFF_EMAIL_DOMAIN`, `WORKOS_STAFF_ORG_ID`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `SESSION_SECRET` (43+ chars), `DATABASE_URL`.

Required outside dev and test: `AWS_REGION`, `BREAKGLASS_BROKER_FUNCTION` (the break-glass broker Lambda), and an `https` `ADMIN_ORIGIN`.

Optional: `ENV` (dev), `AUTOPILOT_ENV`, `HOST` (127.0.0.1), `PORT` (8081), `TRUST_PROXY_HOPS` (0), `LOG_LEVEL` (info), `HARDWARE_KEY_AAGUIDS` (empty, so nobody can enrol), `FIDO_MDS_SERVERS`.

A missing or malformed variable exits with code 78 and names the variable, never its value. Empty strings count as unset.

`PORT` defaults to 8081, the same as the workers' `HEALTH_PORT`. Set one of them when both run on one host.

## Break-glass

With `BREAKGLASS_BROKER_FUNCTION` set, `/breakglass` invokes that Lambda with the task role. Without it (dev only) the route answers 404.

## Egress

Before it listens, the process installs the egress guard. Allowed hosts: `api.workos.com`, `mds3.fidoalliance.org`, `*.amazonaws.com`. Any other outbound call fails.

## Health and shutdown

- `GET /readyz` runs `select 1` against the database. It answers 503 while draining or when the database is unreachable.
- On SIGTERM or SIGINT the server stops taking requests, drains for up to 25 s, closes the pool and exits. An uncaught error drains the same way, then exits non-zero.

## Terms register (`/terms`, T-953)

`/terms` lists what each application site's terms allow, who confirmed it, and the weekly watcher's open tasks. It is open to an `admin` and to staff holding the `terms_confirmer` grant; anyone else gets a 403.

- **Confirm an entry.** An `auto_allowed` entry sends without a click only while a person has confirmed its exact hash (cole or a lawyer, never a build session). The button asks for a key touch tied to that one entry, hash and capacity. The hash is computed on the server from the deployed register; the page's copy is only checked against it, and a mismatch refuses. Changing an entry changes its hash, so the site is one click again until it is confirmed again.
- **Who confirms.** Only an `admin` gives or takes `terms_confirmer`, with a key touch tied to that person and direction. A confirmation counts only while its confirmer is active and still holds the grant.
- **Withdraw** a confirmation from the page, and **close a task** with a written note (10 to 500 characters). Both are audited (`terms.withdraw`, `terms.close`); closing a task changes nothing in the register or the confirmations.
- **The actor is the signed-in staff member.** No request field names who acts: an `actorId` in a body is ignored.
- **A changed page** (`changed`), a page that stopped answering (`unreachable`) and a re-read date near (`reread_due`) each show as a task. Nothing moves until a person reads the page and, if the entry must change, a reviewed PR edits the register.
