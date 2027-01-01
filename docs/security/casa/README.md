# Google OAuth verification and CASA (T-513)

Autopilot asks for one Google scope, `https://www.googleapis.com/auth/gmail.modify`. Google classes it as **restricted**, so before public launch we need two things:

1. **Restricted-scope verification** of the OAuth app (brand, domain, privacy policy, scope justification, demo video).
2. A **CASA security assessment** by an authorized lab, which ends in a Letter of Validation (LOV). We need it because Gmail data reaches our servers.

Both repeat every 12 months after the LOV. Until Google approves the scope, the app is capped at 100 connected mailboxes; the API enforces this (`UNVERIFIED_USER_CAP`, T-504).

This folder is the evidence pack. The repository can prepare everything here, but the steps marked **cole** need a person with the Google Cloud project, the domain and a payment method.

| File                                                                       | What it is                                                                                             |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [scope-justification.md](scope-justification.md)                           | Text for the Verification Center: use case, why `gmail.modify` and why a narrower scope is not enough  |
| [data-flows.md](data-flows.md)                                             | Where Gmail data goes, what is kept, for how long, and who can read it (with diagram)                  |
| [controls.md](controls.md)                                                 | Google's required security measures and Limited Use clauses, each mapped to our control, code and test |
| [assessment-evidence.md](assessment-evidence.md)                           | CASA scope, SAST/DAST plan, policies, and where scan output is stored (`scans/`)                       |
| [demo-video.md](demo-video.md)                                             | Shot list for the YouTube demo video Google requires                                                   |
| [status.json](status.json)                                                 | Dates of each external step; the daily revalidation reminder reads it                                  |
| [../../legal/privacy-policy.md](../../legal/privacy-policy.md)             | Privacy policy with the Google API Limited Use disclosure                                              |
| [../../runbooks/casa-revalidation.md](../../runbooks/casa-revalidation.md) | Annual revalidation runbook                                                                            |

## Process and status

| #   | Step                                                                                                                                             | Who                         | Needs                            | Status              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | -------------------------------- | ------------------- |
| 1   | Public homepage on our domain that describes the product                                                                                         | cole                        | domain, web deploy               | not started         |
| 2   | Privacy policy hosted on the same domain and linked from the consent screen                                                                      | cole (publish), repo (text) | step 1                           | text drafted        |
| 3   | Verify domain ownership in Google Search Console                                                                                                 | cole                        | DNS access                       | not started         |
| 4   | OAuth consent screen branding (name, logo, support email, authorized domain), then brand verification (2–3 business days; publish within 7 days) | cole                        | steps 1–3                        | not started         |
| 5   | Declare `gmail.modify` on the Data Access page                                                                                                   | cole                        | step 4                           | not started         |
| 6   | Record the demo video and upload it to YouTube as Unlisted                                                                                       | cole                        | staging with a real OAuth client | shot list ready     |
| 7   | Submit restricted-scope verification with up to three documentation links                                                                        | cole                        | steps 1–6                        | text ready          |
| 8   | Answer Google Trust & Safety follow-ups                                                                                                          | cole + repo                 | step 7                           | —                   |
| 9   | CASA: Google assigns AL1 or AL2; engage an App Defense Alliance authorized lab                                                                   | cole (contract, payment)    | Google's request                 | not started         |
| 10  | Lab assessment, remediation, Letter of Validation                                                                                                | repo (fixes), cole          | step 9                           | evidence pack ready |
| 11  | Record the LOV date in `status.json` (this starts the reminder)                                                                                  | repo                        | step 10                          | —                   |

Acceptance criteria:

- (1) Google approves the restricted scope for production.
- (2) A Letter of Validation from an authorized lab is on file.
- (3) A revalidation reminder fires 11 months after the LOV.

Criterion 3 is in place now: the `casa-revalidation` job in `.github/workflows/scheduled-security.yml` runs `tools/casa/revalidation.ts` daily and opens an issue once the date passes. Criteria 1 and 2 depend on steps 1–10.

## What Google checks, and where we answer it

- **Approved use case.** Gmail lists "applications that enhance the email experience for productivity purposes". Autopilot's inbox triage is that use case: it labels job-search mail and archives confirmed rejections and receipts, with undo.
- **Limited Use.** Limited Use covers four rules: use the data only for the user-facing feature; no transfers except for that feature, security or law; no human reading; no ads and no model training. See [controls.md](controls.md) section 2.
- **Required security measures for restricted scopes.** These are encryption at rest and in transit, encrypted tokens, managed keys, and protection against prompt injection. See [controls.md](controls.md) section 1.
- **In-product disclosure.** It must appear immediately before consent and not only in the privacy policy. The web connect page renders `GMAIL_CONSENT_DISCLOSURE` from `packages/inbox/src/gmail/disclosure.ts`.

## Sources (checked 2026-12-19)

- Restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Security assessment (CASA, AL1/AL2, annual): https://support.google.com/cloud/answer/13465431
- CASA assurance levels: https://appdefensealliance.dev/casa/casa-tiering
- Google Workspace user data and developer policy (Gmail approved uses, Limited Use, required security measures): https://developers.google.com/workspace/gmail/api/policy
- Google API Services User Data Policy: https://developers.google.com/terms/api-services-user-data-policy
- Anthropic Commercial Terms ("Anthropic may not train models on Customer Content from Services"): https://www.anthropic.com/legal/commercial-terms

## Gmail is off until this is recorded (T-1018, ADR-0043)

Google's approval no longer blocks the launch. It blocks one thing: offering the Gmail connection. `status.json`
has `gmailOffered` (false until all of the following are dated) plus `letterOfValidationOn`,
`restrictedScopeApprovedOn` and `addendumAnswerRecordedOn` (the answer to question 39 of the lawyer list: whether
Google's Workspace AI Tools Addendum from 2027-02-01 covers our sorting). Gate G10 fails only when `gmailOffered`
is true or missing without all three. Prod infra refuses the four `prodGmail*` settings while they are not
recorded, so no prod page can offer the connection. The limit of 100 counts everyone who ever connected
(`gmail_connect_ledger`), not only the connections that exist now.
