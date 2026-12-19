# Support console (apps/admin) staging and bootstrap checklist (T-512)

The admin app has only run against a faked identity provider and a faked WebAuthn library. Do this once per environment before anyone signs in.

## Configuration

`ADMIN_ORIGIN` (https), `STAFF_EMAIL_DOMAIN`, `WORKOS_STAFF_ORG_ID` (a WorkOS organization separate from consumer sign-in), `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `SESSION_SECRET` (32+ random bytes, base64), `DATABASE_URL` (the admin login, see infra.md), `HARDWARE_KEY_AAGUIDS` (comma list), `FIDO_MDS_SERVERS` (optional, default the official FIDO MDS3 server). The WorkOS redirect URI is `<ADMIN_ORIGIN>/auth/callback`.

`HARDWARE_KEY_AAGUIDS` is empty by default, which means nobody can enrol a key. Fill it from the FIDO Alliance Metadata Service entries for the exact security-key models the company buys, and have a second person check the list. Do not copy AAGUIDs from blog posts.

## First admin (no seed, no default account)

1. Through break-glass database access, insert two `staff_users` rows (two admins, so one can enrol the other): `INSERT INTO staff_users (auth_subject, email, role) VALUES ('<WorkOS user id>', '<email>', 'admin');`
2. For each, insert a one-time code issued by the other: pick a random code, store `sha256` of it with dashes and spaces removed and upper-cased in `staff_enrolments (staff_user_id, code_hash, issued_by, expires_at)` with an expiry of at most one hour.
3. Each admin signs in with SSO, enters their code at `/mfa` and touches their key. Every later staff member is added and enrolled in the console by an admin.
4. An admin with no active key cannot create or enrol staff (the database refuses it), so both bootstrap admins must register a key first.

## Ending a user's sessions

`/sessions` calls the WorkOS HTTP API with `WORKOS_API_KEY` (`GET /user_management/users/{id}/sessions`, then `POST /user_management/sessions/revoke` per active session). That key must belong to the same WorkOS environment as consumer sign-in, because the users it ends are consumer users. These two endpoints have only run against a fake; before the first use, end a test user's session in staging and confirm they are signed out. If the provider fails after the database step, the page says so and the action can be repeated safely.

## Checks

- Sign-in as a member of another WorkOS organization, or with Magic Auth, is refused and appears in `staff_audit_events` as `staff.sign_in_failed`.
- A key whose AAGUID is not on the list, or whose attestation is `none` (a passkey from a phone or laptop), is refused at registration.
- Disabling a member ends their session on its next request.
- With a consented grant open, `/grants/<id>` shows only the granted scopes and writes one `support.data.view` row per scope to the user's audit log.
- `pg_auth_members` check from infra.md passes.

Known limit: the key's attestation certificate chain is not validated against the FIDO Metadata Service; the allowlist and in-person enrolment carry the trust.

## Signing staff out everywhere (T-512 follow-up)

Console sessions are sealed cookies, so they cannot be revoked one by one. Each cookie carries the member's `session_epoch`, and every request compares it with the database. Raising the epoch ends every session of that member at once.

- Any member can use "Sign out of every session" on the home page. An admin with a live security key can use "Sign out everywhere" next to any member on the staff list. Each use is audited as `staff.session.revoke_all`.
- The epoch also rises when a key is retired as possibly cloned (`staff.key.clone_suspected`), so a stolen session ends with it.
- This is local only. The WorkOS session is not revoked, so also end the member's sessions in the WorkOS dashboard when offboarding or after a compromise (tracked follow-up).

## FIDO metadata checks (T-512 follow-up)

At startup the console loads the signed FIDO Metadata Service BLOB and puts the WebAuthn library in strict mode. If the load fails the app does not start, so the admin service's egress must allow `mds3.fidoalliance.org` and the certificate revocation (CRL) hosts the library fetches while checking chains, or the app will not start. From then on, registering a key:

- is refused when its AAGUID has no metadata statement;
- is refused when its attestation certificate chain does not end at that statement's roots, or when the statement's status reports show a compromise;
- is refused when it carries no certificate chain (self attestation), in addition to the AAGUID allowlist and `none` attestation rules above.

The BLOB is refreshed by the library when stale; a failed refresh makes lookups fail rather than use old data.
