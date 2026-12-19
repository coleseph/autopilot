# Support console (apps/admin) staging and bootstrap checklist (T-512)

The admin app has only run against a faked identity provider and a faked WebAuthn library. Do this once per environment before anyone signs in.

## Configuration

`ADMIN_ORIGIN` (https), `STAFF_EMAIL_DOMAIN`, `WORKOS_STAFF_ORG_ID` (a WorkOS organization separate from consumer sign-in), `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `SESSION_SECRET` (32+ random bytes, base64), `DATABASE_URL` (the admin login, see infra.md), `HARDWARE_KEY_AAGUIDS` (comma list). The WorkOS redirect URI is `<ADMIN_ORIGIN>/auth/callback`.

`HARDWARE_KEY_AAGUIDS` is empty by default, which means nobody can enrol a key. Fill it from the FIDO Alliance Metadata Service entries for the exact security-key models the company buys, and have a second person check the list. Do not copy AAGUIDs from blog posts.

## First admin (no seed, no default account)

1. Through break-glass database access, insert two `staff_users` rows (two admins, so one can enrol the other): `INSERT INTO staff_users (auth_subject, email, role) VALUES ('<WorkOS user id>', '<email>', 'admin');`
2. For each, insert a one-time code issued by the other: pick a random code, store `sha256` of it with dashes and spaces removed and upper-cased in `staff_enrolments (staff_user_id, code_hash, issued_by, expires_at)` with an expiry of at most one hour.
3. Each admin signs in with SSO, enters their code at `/mfa` and touches their key. Every later staff member is added and enrolled in the console by an admin.

## Checks

- Sign-in as a member of another WorkOS organization, or with Magic Auth, is refused and appears in `staff_audit_events` as `staff.sign_in_failed`.
- A key whose AAGUID is not on the list, or whose attestation is `none` (a passkey from a phone or laptop), is refused at registration.
- Disabling a member ends their session on its next request.
- `pg_auth_members` check from infra.md passes.

Known limit: the key's attestation certificate chain is not validated against the FIDO Metadata Service; the allowlist and in-person enrolment carry the trust.
