# ADR-0006 — Managed authentication with WorkOS AuthKit

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** cole chose a managed provider (D-05); the WorkOS pick was made in T-001 after the pricing and data-processing check below, and is open to cole's veto in the T-001 PR.
- **Source:** D-05

## Context

We need passkeys, email magic link, Google sign-in, MFA, and step-up for sensitive actions (export, delete, enabling Auto, approving agent actions), with as little account-security code of our own as possible. cole chose a managed provider over self-hosted Better Auth; the pick between WorkOS AuthKit and Clerk was left to T-001.

Checked 2026-12-18/19 against vendor pages:

|                                         | WorkOS AuthKit                                                                                                                      | Clerk                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Price                                   | Free to 1M MAU; then $2,500 per extra 1M                                                                                            | Free plan has no passkeys or MFA; Pro $25/mo ($20 annual), 50k MRU included, then $0.02 down to $0.012 per MRU |
| Passkeys, MFA, magic auth, social login | Included free                                                                                                                       | Pro only                                                                                                       |
| Step-up                                 | `auth_time` claim plus `max_age` re-auth (RFC 9470); can't demand a specific factor per request                                     | `reverification` with `strict_mfa` levels; first-class React hooks                                             |
| Bot protection                          | Radar: 1,000 checks free, then $100 per 50k                                                                                         | 10k checks free, then $0.002 each; advanced only on Business                                                   |
| Custom auth domain                      | $99/mo                                                                                                                              | Included                                                                                                       |
| Hosting / subprocessors                 | AWS, United States (published list: AWS, Cloudflare, Datadog, Postmark, SendGrid, Twilio for MFA SMS, Sentry and analytics vendors) | List only in their trust portal; not checked in detail                                                         |
| Standards                               | OIDC, RFC 9470                                                                                                                      | Proprietary session model with SDKs                                                                            |

Sources: workos.com/pricing, workos.com/docs/authkit/reauthentication, trust.workos.com/subprocessors, clerk.com/pricing, clerk.com/docs/guides/secure/reverification.

## Options

1. WorkOS AuthKit.
2. Clerk (Pro plan).

## Decision

WorkOS AuthKit. It is hosted on AWS in the US (consistent with ADR-0001 and ADR-0016), includes every factor we need at no per-user cost, and uses standard OIDC and RFC 9470 step-up, so swapping providers later costs us an adapter, not a rewrite.

Implementation rules for T-103:

- Our `users` table is keyed by our own UUID with the WorkOS user id as an external reference; nothing outside `apps/api/auth` imports the WorkOS SDK (Semgrep rule in T-003).
- MFA is required at the environment level, so every interactive sign-in has a second factor or a passkey.
- Sensitive actions require `auth_time` within 5 minutes; otherwise the API returns a typed `step_up_required` error and the web app re-authenticates with `maxAge: 0`.
- T-103's design pass must prove that a `maxAge: 0` re-auth asks for the second factor. If it doesn't, sensitive actions add a WorkOS MFA API challenge (TOTP or passkey) before proceeding.
- Extension pairing tokens are our own: short-lived, audience-bound, minted by the API after a web session approves pairing. They never carry WorkOS tokens.
- SMS is not offered as a factor (SIM-swap risk), so the Twilio subprocessor path is not used.
- Custom auth domain ($99/mo) is added before public launch, not during build.

## Consequences

- Runtime cost is about $0 during build and $99/mo once the custom domain is on. Clerk would cost $25/mo now and about $1,000/mo at 100k active users.
- Step-up needs a little more code than Clerk's `strict_mfa`; that code lives in one middleware with a truth-table test.
- WorkOS joins the published subprocessor list (doc 05 §6).
- Fallback: Clerk Pro. The auth adapter boundary keeps a switch to one item.

## Unblocks

T-103.
