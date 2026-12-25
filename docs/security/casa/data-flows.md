# Gmail data flows (T-513 evidence)

This document covers every place Google user data goes. Code: `packages/inbox/src/gmail/` (consent, push, sync, undo, disconnect) and `packages/inbox/src/classifier/` (classification and minimization). Infra: `infra/src/constructs/keys.ts` and `compute.ts`.

```mermaid
flowchart LR
  U[User browser] -- "1 consent (PKCE, state)" --> G[Google OAuth]
  G -- "2 code" --> API[API service]
  API -- "3 exchange, profile" --> G
  API -- "4 Encrypt(refresh token)\ncredentials key, row context" --> KMS[(AWS KMS\ncredentials key)]
  API -- "5 ciphertext, mailbox address,\ncursor" --> DB[(Postgres, RLS)]
  PS[Google Pub/Sub] -- "6 push: address + history id\n(OIDC-signed)" --> API
  API -- "7 outbox gmail.sync (ids only)" --> DB
  W[Inbox worker] -- "8 Decrypt(refresh token)" --> KMS
  W -- "9 refresh, history.list,\nmessages.get, modify" --> GM[Gmail API]
  W -- "10 minimized excerpt\n(only when rules cannot decide)" --> GW[LLM gateway] --> AN[Anthropic API]
  W -- "11 ids, sender domain, category,\nconfidence, action, undo labels" --> DB
  U -- "12 activity, undo, disconnect" --> API
```

## The phone entry point (T-926)

The phone connects Gmail through the same Google OAuth client, scope and redirect URI. The app never receives a Google code or token: the code goes from Google to our web callback and on to the API, as it does for the web.

```mermaid
flowchart LR
  A[Phone app] -- "1 start (mobile bearer,\nPKCE challenge)" --> API[API service]
  API -- "2 link with a 120 s\nsingle-use ticket" --> A
  A -- "3 open link in the system\nbrowser session" --> WH["Web hand-off\n/m/gmail-start"]
  WH -- "4 trade ticket" --> API
  API -- "5 Google URL + flow cookie" --> WH
  WH -- "6 consent (PKCE, state)" --> G[Google OAuth]
  G -- "7 code" --> CB["Web callback\n/inbox/callback"]
  CB -- "8 code + flow cookie" --> API
  CB -- "9 app link: one-time\nreturn nonce, no code" --> A
  A -- "10 finish (pairing from bearer,\nPKCE verifier, return nonce)" --> API
  API -- "11 exchange, then as web hops 3-5" --> G
```

The phone sees only the start link and the final status. The API mints the return nonce when it accepts the callback and keeps only its hash. A flow can be finished only by the phone that started it, through the browser that consented (controls.md section 4).

## What each hop carries

| Hop | Data                                                                                                                                                     | Protection                                                                                                                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–3 | OAuth code, then access and refresh tokens, profile (address, history id)                                                                                | TLS; PKCE S256; single-use state bound to the signed-in user, kept 10 minutes; only `gmail.modify` requested                                                                                                          |
| 4   | Refresh token                                                                                                                                            | KMS Encrypt with the dedicated credentials key. The encryption context is user, table, column and row id. The API role can Encrypt only (`GmailTokenSealOnly`).                                                       |
| 5   | Ciphertext, lowercased mailbox address, history cursor, mode, status                                                                                     | RDS encrypted with the data key; RLS by user; unique per user and per mailbox                                                                                                                                         |
| 6   | Mailbox address and history id                                                                                                                           | Google OIDC token verified: RS256, Google issuer, our audience, our push service account, our subscription. A forged push gets 401.                                                                                   |
| 7   | User id and history id                                                                                                                                   | Transactional outbox; payload schema allows ids only                                                                                                                                                                  |
| 8   | Refresh token                                                                                                                                            | Only the workers role can call KMS Decrypt (`GmailTokenOpen`), and only with the row context. The plaintext lives in memory for one sync.                                                                             |
| 9   | Message headers and body, labels                                                                                                                         | TLS to `gmail.googleapis.com`; redirects refused; every response Zod-validated; the access token is never stored                                                                                                      |
| 10  | Sender domain, an authenticated flag, and subject plus body after minimization                                                                           | See the minimization rules below. Sent through the gateway only (no direct SDK use), on the `classifyEmail` route: no tools, enum output, `cache: 'none'`. Anthropic does not train on API inputs (Commercial Terms). |
| 11  | Gmail message and thread ids, sender domain, category, confidence, method, action, dry-run flag, received time; for undo, the label ids before and after | No subject, body or sender address is stored anywhere. Tested in `gmail.int.test.ts`, which plants markers and checks every table, the logs, the spans, the LLM ledger and a scrubbed Sentry event.                   |
| 12  | The activity list (same fields as 11)                                                                                                                    | Session auth with CSRF; the user sees only their own rows (RLS)                                                                                                                                                       |

Minimization rules for hop 10:

- quoted replies are dropped;
- addresses become `[email]`;
- links become `[link:host]`;
- runs of four or more digits become `[number]`;
- the subject is capped at 300 characters and the body at 2,000.

Mail that the rules already recognize, verification codes included, is never sent to the model.

## Retention and deletion

| Data                       | Kept                                                                                 | Deleted by                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Refresh token (ciphertext) | While connected                                                                      | Disconnect: revoked at Google, then the row is deleted. Account deletion cascades. |
| Access token               | Memory only, for one sync                                                            | Process exit                                                                       |
| Message content            | Memory only, for one classification                                                  | Never stored                                                                       |
| `email_events`             | 18 months                                                                            | Retention purge (T-210), disconnect, account deletion                              |
| `undo_log`                 | 30 days                                                                              | Retention purge, disconnect, account deletion                                      |
| Anthropic API              | Per Anthropic's Commercial Terms and data processing addendum; not used for training | Anthropic                                                                          |

## Who can read it

- **Users** see only their own activity, and only the fields in hop 11.
- **Staff** never read Gmail content: none is stored. Support access (T-512) shows only an inbox summary: per message, the category, method, action and time, with no sender and no content. It requires the user's time-limited grant and is audited.
- **AI provider.** It receives the minimized excerpt in hop 10 for that one request.
- **No other third parties.** No ads, no data brokers, no sale, and no use for model training.
