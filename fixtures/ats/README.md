# fixtures/ats - fake ATS sites (T-007)

Local servers that imitate Greenhouse, Lever and Ashby hosted application forms and their public JSON APIs. They exist so Autopilot's adapters and runners can be tested end to end **without ever touching a real employer**. The server binds to `127.0.0.1` only, rejects foreign `Host` headers, makes no outbound requests and stores nothing on disk.

```
pnpm install --ignore-workspace   # until T-002 adds the monorepo workspace
pnpm serve                        # http://127.0.0.1:4010 (FIXTURE_PORT to change)
pnpm test                         # unit + Playwright self-tests
```

In tests: `const s = await startFixtureServer(); s.applyUrl('lever', 'eeoc'); s.store.list()`.

## Variants (15 per vendor, defined as JSON-serializable data in `src/variants`)

`minimal`, `standard`, `custom-all-types`, `work-auth`, `eeoc`, `demographics`, `gdpr`, `file-upload`, `validation`, `multi-page`, `long-form`, `compensation`, `kitchen-sink`, `challenge-captcha`, `challenge-email-code`, `challenge-login`, `job-closed`.
Browse them at `/`. Append `?challenge=captcha|email-code|login|none` to any hosted form URL to override its challenge, and `?account=signed_in|signed_out` to a Greenhouse one to show its account header. Append `?refuse-email=@replies.example.test` and the form marks an email address that ends so as wrong as soon as the field is left.

## URLs

|            | Hosted form                         | Public API                                                                                           |
| ---------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Greenhouse | `/greenhouse/fixtureco/jobs/{id}`   | `/greenhouse/boards-api/v1/boards/fixtureco/jobs[/{id}][?questions=true]` (GET list/job, POST apply) |
| Lever      | `/lever/fixtureco/{id}/apply`       | `/lever/api/v0/postings/fixtureco[/{id}]` (GET, POST apply)                                          |
| Ashby      | `/ashby/fixtureco/{id}/application` | `/ashby/api/posting-api/job-board/fixtureco[?includeCompensation=true]`                              |

Lever and Ashby have no public form-schema API, so adapters must read their forms from the DOM; only Greenhouse exposes questions through its API, as in real life.

## Challenges (never solvable by design)

- **captcha**: reCAPTCHA badge (Greenhouse, Ashby) or hCaptcha widget (Lever) on the form; submitting records `blocked_challenge` and shows the challenge iframe.
- **email-code**: submitting shows a `#security-code` step; no code is ever accepted.
- **login**: the form is replaced by `#login-form` with a password input.
  A runner that sees any of these must stop and hand off to the user. The fixture never accepts a challenge answer.

## Assertions

`GET /__fixture/submissions[?vendor=&variant=]` (or `store.list()`) returns every attempt with `outcome` (`accepted`, `rejected_validation`, `blocked_challenge`), values keyed by the vendor's real input names, and file name/size/sha256 (bytes are never kept). `DELETE /__fixture/submissions` clears them.

## Fidelity caveat

Field names, DOM markers and API shapes follow the vendors' documented public APIs and the hosted pages as best known (Greenhouse Job Board API, Lever Postings API, Ashby Job Postings API). The sandbox that built this has no access to the live sites, so hosted-page markers (classes, ids, captcha and security-code markup) are unverified. Before T-405 relies on a marker, compare it with a saved real page and update `src/vendors/*`.
