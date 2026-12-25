# Scope justification (Verification Center text)

Paste the sections below into the restricted-scope verification form. Keep them in sync with the code. The behaviour they describe lives in `packages/inbox/src/gmail/` and `packages/inbox/src/classifier/`.

## Application type

Productivity application that enhances the email experience. It labels and organizes the user's own job-search email.

## Requested scope

`https://www.googleapis.com/auth/gmail.modify`. We request no other Google scope. The consent request asks only for this scope, with `access_type=offline` and PKCE.

## How the scope is used

Autopilot helps people manage a job search. Applying to many jobs fills an inbox with application receipts, rejections, interview invitations, assessment links and recruiter messages. Missing an interview invitation in that noise is costly.

With the user's consent, Autopilot does the following:

1. **Reads new inbox messages as they arrive.** It uses a Gmail push notification (`users.watch`) and then `users.history.list` and `users.messages.get`. It reads only mail that arrives after the user connects, never older mail.
2. **Classifies each message** into one of seven categories: interview scheduling, assessment, rejection, application receipt, recruiter outreach, verification code or other.
   - Fixed rules decide most messages.
   - When rules cannot decide, a minimized excerpt goes to our AI provider for a category only.
   - Before the excerpt is sent, addresses, digit runs, link paths and quoted replies are removed.
3. **Applies labels**, such as "Autopilot/Interview", with `users.labels.create` and `users.messages.modify`.
4. **Optionally removes `INBOX`** to archive mail, only when the user has switched from dry run to active mode. Only rejections and application receipts from an authenticated sender, at high confidence, are ever archived. Interview, assessment and recruiter mail is never archived, and verification-code mail is never touched.
5. **Undo.** The user can undo any label or archive action for 30 days from an activity log in the product. Undo restores the message's previous labels with `users.messages.modify`.
6. **Disconnect.** On disconnect we call `users.stop`, revoke the grant at Google, and delete the stored token and all triage history.

Nothing is deleted, trashed, sent, forwarded or drafted. We store no subject, body or sender address. We store only Gmail message ids, the sender domain, the category, a confidence, how it was decided and the action taken.

## Why a narrower scope is not enough

| Scope                                         | Why it does not work                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gmail.labels`                                | Creates and edits label definitions only. It cannot read messages, so it cannot classify them, and it cannot apply a label to a message.                                                                                                                                                                                                                                        |
| `gmail.metadata`                              | Gives headers without bodies, and Google does not allow `messages.modify` with it. Applying labels and archiving needs `gmail.modify`. Headers alone also cannot tell an interview invitation from a rejection, because both come from the same ATS sender with similar subjects. Our evaluation set has many such pairs, and a misfiled interview is the harm we must prevent. |
| `gmail.readonly`                              | Reading works, but labels cannot be applied and nothing can be archived, so the feature the user asked for cannot work.                                                                                                                                                                                                                                                         |
| `gmail.send`, `gmail.compose`, `gmail.insert` | Not needed and not requested.                                                                                                                                                                                                                                                                                                                                                   |
| Full `https://mail.google.com/`               | Includes permanent delete. We never delete, so we do not ask for it.                                                                                                                                                                                                                                                                                                            |

`gmail.modify` is the narrowest scope that can both read a message and change its labels.

## User-facing feature and visibility

- The feature is prominent in the product: an inbox settings page with the connection status, dry-run/active switch, activity log with undo, and Disconnect.
- Before Google's consent screen, the product shows the disclosure from `packages/inbox/src/gmail/disclosure.ts`. It covers what is read, what is changed, what goes to the AI provider, what is stored, and the Limited Use statement.

## Entry points

The scope is requested from two entry points, both from the inbox settings and never at sign-in: the web inbox page and the phone app's Inbox screen (T-926). The phone uses the same OAuth client, the same scope and the same redirect URI (the web callback), so the verified consent screen and this justification are unchanged. Consent opens in the system browser (Google refuses embedded web views), and the app never holds a Google token. See [data-flows.md](data-flows.md) for the flow.

## Documentation links (up to three)

1. Privacy policy: `https://<domain>/privacy`, from [docs/legal/privacy-policy.md](../../legal/privacy-policy.md).
2. Inbox help page: `https://<domain>/help/gmail`. It is built from this file and [data-flows.md](data-flows.md).
3. Demo video: an unlisted YouTube link, following [demo-video.md](demo-video.md).
