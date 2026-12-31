# Chrome Web Store checklist (T-408 §10)

Fill this in for every submission. Each line names the test or manual check that backs it. A
line whose check fails blocks the release.

## Single purpose

| Item                 | Statement for the listing                                                                                                                                                                       | Backed by                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single purpose       | "Fills job applications you approved in Autopilot on supported career sites (Greenhouse, Lever, Ashby). You press Submit yourself, or turn on automatic sending in Autopilot."                  | Manual: listing text matches; `manifest.ts` description                                                                                                                                                                                                                     |
| One way to submit    | The extension presses Submit only for an application that the user's own approval of automatic sending covers, right after our server says so. For every other application the user presses it. | `bundle.test.ts` (built bundles), dependency-cruiser `extension-submits-only-from-send-click`, semgrep `autopilot.extension-one-clicker` and `autopilot.extension-no-submit`, e2e `send.e2e.test.ts`, `extension.e2e.test.ts` (no fixture submission until the user clicks) |
| Not on blocked sites | The extension does nothing on LinkedIn, Indeed or Glassdoor.                                                                                                                                    | `hosts.test.ts`, `manifest.test.ts` (AB-09)                                                                                                                                                                                                                                 |

## Permission justifications

| Permission                                  | Justification for the dashboard                                                         | Backed by                                                     |
| ------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `storage`                                   | Keeps the sign-in token for this browser session and the user's auto-fill preference.   | `tokens.test.ts`, `fill.test.ts` (no plan values stored)      |
| `sidePanel`                                 | The Autopilot panel: connect, fill this page, save job.                                 | `manifest.test.ts`                                            |
| `activeTab`                                 | Acts only on the tab the user is looking at when they press Fill or Save.               | `manifest.test.ts`                                            |
| `identity`                                  | Connects the extension to the user's Autopilot account with `launchWebAuthFlow` (PKCE). | `pairing.test.ts`                                             |
| `alarms`                                    | Asks once a minute whether an application waits to be sent from this browser.           | `manifest.test.ts`                                            |
| `tabGroups`                                 | Names the group of the tab it sends from "Autopilot", so the user can see it.           | `manifest.test.ts`                                            |
| Host: Greenhouse, Lever, Ashby career pages | The pages the extension fills. The list comes from the adapter registry.                | `manifest.test.ts` (exact host list)                          |
| Host: Autopilot API                         | Fetches the approved fill plan and reports the outcome.                                 | `manifest.test.ts`                                            |
| Host: Autopilot files                       | Downloads the user's own resume, through a short-lived link, to attach it.              | `manifest.test.ts`, `fill.test.ts` (origin check, 10 MiB cap) |

`manifest.test.ts` pins that there is no `tabs`, `scripting`, `webRequest`, `cookies`, `<all_urls>`, `externally_connectable`, `web_accessible_resources` or custom CSP.

## Remote code

| Item                                                                                                               | Backed by                                                             |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| No remote code: all JavaScript ships in the package; no `eval`, `new Function`, remote scripts or `executeScript`. | `bundle.test.ts`; MV3 default CSP (no custom CSP, `manifest.test.ts`) |
| The panel loads its script from a file and never renders HTML from data.                                           | `bundle.test.ts` (side panel checks), `view.test.ts`                  |

## Data use disclosures (must match docs/legal/privacy-policy.md)

| Data type in the dashboard                                                               | Collected?                                                                                                                                                                                             | Why                     | Backed by                                                                                       |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------- |
| Personally identifiable information (name, email, phone)                                 | Used, not collected by the extension: values come from the user's Autopilot account and go only into that user's own application form.                                                                 | Application filling     | Manual: privacy policy section on applications                                                  |
| Website content                                                                          | The URL of the career page in the active tab, or in the tab the extension sends from, is sent to Autopilot to find the user's application. The page title is sent only when the user presses Save job. | Matching and saved jobs | `fill.test.ts` (sender URL only), `extension.int.test.ts` (saved job stores URL and title only) |
| Authentication information                                                               | A session token, and while it sends one application a one-time token for it, kept in `storage.session` (cleared on browser restart), never readable by content scripts.                                | Sign-in                 | `tokens.test.ts`                                                                                |
| Health, financial, location history, web history, user activity, personal communications | Not collected.                                                                                                                                                                                         | Not applicable          | Manual review of `messages.ts` (closed message set)                                             |

Certify in the dashboard:

- Data is not sold to third parties.
- Data is not used or transferred for purposes unrelated to the single purpose.
- Data is not used or transferred to determine creditworthiness or for lending.

## Limited use statement

The listing and the privacy policy carry: "Autopilot's use of information received from the
browser extension is limited to filling and sending the applications you approved and reporting their outcome
to your Autopilot account. We do not sell it, use it for advertising, or use it to train AI
models." Manual check: the text appears on the listing and in the privacy policy.

## Before you submit

- [ ] The `extension-release` run for this version is green, and `gh attestation verify` passed in its upload job.
- [ ] The privacy policy URL on the listing is live on our domain and matches the table above.
- [ ] Screenshots show the side panel and a filled fixture form, never a real employer's form with real data.
- [ ] The version in the dashboard equals the workflow input.
