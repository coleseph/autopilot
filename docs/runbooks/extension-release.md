# Extension release (T-408 §10)

Uploads are made only by `.github/workflows/extension-release.yml`, on manual dispatch from
`main`. Upload credentials exist only in the protected `extension-release` environment, so no
developer machine can upload a build.

## One-time setup (cole)

1. **Store account.** Register a Chrome Web Store developer account on the company Google
   account, with 2-step verification on. Note the publisher id (Developer Dashboard, Account,
   Publisher settings).
2. **Item.** Create the item once by hand in the dashboard: upload any `extension-release`
   artifact zip. The API cannot create items. Note the extension id.
3. **Pairing redirect.** Add `prod=https://<extension id>.chromiumapp.org/pair` to the web app's
   `EXTENSION_REDIRECT_URIS` (ADR-0023). Until then, pairing refuses the store build.
4. **OAuth client.** In a Google Cloud project owned by the company, enable the Chrome Web Store
   API and create an OAuth client of type Desktop. Get a refresh token for the scope
   `https://www.googleapis.com/auth/chromewebstore` while signed in as the publisher account.
5. **Environment.** GitHub, Settings, Environments, `extension-release`:
   - Required reviewers: cole (and one more maintainer when there is one). Prevent self-review.
   - Deployment branches: `main` only.
   - Secrets: `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`, `CWS_PUBLISHER_ID`,
     `CWS_EXTENSION_ID`.
6. **Repository variables** (not secret): `EXTENSION_PROD_API_ORIGIN`,
   `EXTENSION_PROD_APP_ORIGIN`, `EXTENSION_PROD_FILES_ORIGIN` (bare `https://` origins; the
   files origin is the bucket host that presigned resume downloads use).

## Each release

1. Fill in `docs/extension/store-checklist.md` for this version.
2. Actions, `extension-release`, Run workflow on `main`, with the version (dotted integers, higher
   than the store's current version).
3. The `build` job builds the prod target, runs the extension tests on it, checks the built
   manifest and zips it. The `attest` job then attests the zip's provenance. The zip is kept as the `extension-zip` artifact for
   30 days.
4. Approve the `upload` job. It verifies the attestation (signed by this workflow on `main`), uploads, waits for the upload to finish
   and submits for review with `STAGED_PUBLISH` (warnings block it).
5. After the store approves, press Publish in the dashboard. Staged builds do not go live by
   themselves.

## When something goes wrong

- **Upload fails with 401 or invalid_grant.** The refresh token was revoked or expired: create a
  new one (step 4) and replace `CWS_REFRESH_TOKEN`.
- **Version already exists.** Re-run with a higher version.
- **Bad build live.** Publish the previous version again from the dashboard, or unpublish. Then
  revoke extension tokens server-side if the build could leak them (T-103 revoke), and open an
  incident (incident-response.md).
- **Credential leak.** Delete the OAuth client in Google Cloud, remove the environment secrets,
  and review the item's history in the dashboard.

## Refusing old builds

The extension sends its manifest version in `x-autopilot-extension-version` on every API call. Setting `EXTENSION_MIN_VERSION` on the API (dotted integers, for example `1.4.0`) refuses older builds with 403 `upgrade_required`, including token refresh, so they stop working within one access-token lifetime. Use it to retire a faulty release after the fix ships. The header is self-reported, so it does not stop a modified or compromised build: for that, revoke pairings (see `docs/runbooks/incident-response.md`). Leave it unset otherwise.
