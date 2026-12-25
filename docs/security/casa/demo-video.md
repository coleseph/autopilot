# Demo video for restricted-scope verification

Google's requirements:

- upload to YouTube as **Unlisted**;
- narration or captions in **English**;
- show the full OAuth grant flow, with the **app name** visible on the consent screen and the **OAuth client ID** visible in the browser address bar;
- show how each requested scope is used in the product.

We have one OAuth client and one scope (`gmail.modify`).

Record against staging with a test Google account and synthetic job mail. Synthetic mail means messages sent to the test account from our own test senders. Never use a real person's mailbox, and never use real employer mail.

## Shot list (about 4 minutes)

1. **Product context (15 s).** Show the signed-in Autopilot home page on our domain. Say: "Autopilot helps job seekers manage applications. This video shows the Gmail inbox triage feature and the gmail.modify scope it uses."
2. **Disclosure (20 s).** Go to Settings, then Inbox, then "Connect Gmail". Show the in-app disclosure (`GMAIL_CONSENT_DISCLOSURE`) on screen and read the Limited Use sentence aloud.
3. **Consent flow (40 s).**
   - Click Continue. Pause on Google's consent screen.
   - Zoom into the address bar to show `client_id=...apps.googleusercontent.com` and `scope=https://www.googleapis.com/auth/gmail.modify`.
   - Show the app name and logo on the consent screen.
   - Grant access.
4. **Dry run (40 s).**
   - Back in Autopilot, the status reads Connected, Dry run.
   - Send the test mailbox one each of: an interview invitation, a rejection, an application receipt and a verification code.
   - Show the activity log: each message has a category and "would label" or "would archive". Gmail itself is unchanged.
5. **Active mode (60 s).**
   - Switch to Active. Send a new rejection and a new interview invitation.
   - In Gmail, show the rejection labelled "Autopilot/Rejection" and out of the inbox.
   - Show the interview invitation labelled "Autopilot/Interview" and still in the inbox.
   - Show the verification code untouched.
   - Say: "Autopilot only adds labels and archives; it never deletes, sends or forwards mail."
6. **Undo (20 s).** In the activity log, click Undo on the rejection. In Gmail, it is back in the inbox and the label is removed.
7. **Data handling (20 s).** Show the activity entry: sender domain, category and action only. Say: "We do not store subjects or bodies. When rules cannot decide, a shortened excerpt goes to our AI provider for a category, and it is not used for training."
8. **Disconnect (25 s).** Click Disconnect and confirm. The status reads Not connected and the activity log is empty. Open myaccount.google.com/permissions and show that Autopilot no longer has access.

## Phone entry point (add about 90 seconds)

Google's video must show every entry point that requests the scope, so record the phone flow too (T-926), on a staging build of the app with the same test account:

9. **Phone disclosure (20 s).** In the app, open Inbox and tap Connect Gmail. Show the full disclosure and the privacy policy link, and read the Limited Use sentence aloud.
10. **Phone consent (40 s).** Continue to the system browser. Pause on Google's consent screen with the app name and, in the address bar, the `client_id` and `scope=...gmail.modify`. Grant access and show the app link returning to the app with the status Connected, Dry run.
11. **Phone activity and disconnect (30 s).** Show the activity list and Undo on a rejection, then Disconnect and the status Not connected.

## Before recording

- Staging is deployed with the production-like OAuth client in Testing mode, and the test account is on its test-user list.
- The browser has no unrelated tabs and no personal bookmarks or accounts showing.
- The video shows no real names or addresses. Use the test account, and blur the address in Gmail's header if needed.
