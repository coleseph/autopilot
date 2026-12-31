# ADR-0033 — Applications are sent with zero clicks unless terms or law need a person

- **Status:** Accepted, amends ADR-0002 and ADR-0003, amended by ADR-0042
- **Date:** 2026-12-25
- **Deciders:** cole
- **Source:** D-25

## Context

ADR-0002 made One-tap the default and left Auto off; ADR-0003 sends a job to One-tap for many reasons, among them a weak match, a reached daily limit or an unfamiliar question. On 2026-12-25 cole decided that anything should be sent without a click if that does not violate terms and conditions, and that one click is for legal and compliance reasons only.

## Options

1. Zero-click by default; one click only where a site's terms or the law need a person.
2. Keep One-tap as the default, with Auto as an opt-in for a narrow set (ADR-0002, ADR-0003).

## Decision

Option 1.

- The candidate approves automatic sending once, at setup, with their own limits and answers (T-955). That approval stands in for the per-application Approved step (T-708) for the sends it covers. A user may still choose to review every application.
- One click is left only for: terms that bar automated sending, or have not been read; a visible bot check, emailed code or login; a new account; a question that certifies something about this application.
- A weak match is skipped, a reached limit waits for the next day, and a required question with no saved answer is asked once and then sent.
- Routes in order of preference: an employer's job in our app, an employer's connected hiring system, the extension in the candidate's own browser, then the cloud runner (T-409).
- Each hiring system opens to other users only after its pilot on cole's own account passes (T-959).

## Consequences

- The rules in ADR-0002 and ADR-0003 stand until the items below merge; no code changes with this ADR. After that, ADR-0003's list of Auto conditions is replaced by the one above. Its deterministic, tested policy with stored reasons stays.
- The extension gets one guarded submit path. The rule that it never submits (T-408 AC 1) ends with T-957 and not before.
- Unchanged: the real-employer guard and SubmitGate, fact-backed claims, risky questions answered only from saved and confirmed answers, no LinkedIn, Indeed or Glassdoor, no accounts made for a user.
- The reading of each site's terms is ours and is not legal advice. An unread or expired entry means one click (T-953).

## Unblocks

T-953, T-955, T-956, T-957, T-969.
