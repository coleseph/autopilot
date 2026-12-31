# Autopilot Privacy Policy

> **DRAFT for T-513. This needs review by counsel before it is published.** Fill in the bracketed items. Google requires the published copy to sit on the same domain as the homepage and to be linked from the OAuth consent screen. Keep the "Google user data" section in sync with `docs/security/casa/` and `packages/inbox/src/gmail/disclosure.ts`.

_Last updated: [date of publication]_

[Company legal name] ("Autopilot", "we") provides a tool that helps you find jobs, prepare and submit applications on public career pages, and organize job-search email. This policy explains what we collect, why, who we share it with, how long we keep it, and your choices. It applies to the Autopilot website, web app, browser extension and mobile app for iPhone and Android.

## 1. What we collect

- **Account details.** Your name and email address, and sign-in events, from our sign-in provider.
- **Your job-search profile.** This covers:
  - the experience, education, skills and preferences you enter or import from a resume;
  - your resumes and other files you upload;
  - the answers you choose to save for application questions.
- **Sensitive answers you choose to give.** Some application forms ask voluntary self-identification questions, for example on gender, ethnicity, veteran or disability status. Answering is always optional, and "decline to answer" is always available. We encrypt these answers with a key specific to your account. We never send them to an AI provider, never log them, and use them only to fill the forms you ask us to fill.
- **Applications.** The jobs you apply to, the status of each application, and the answers submitted for each one.
- **Gmail data**, only if you connect Gmail. See section 4.
- **Employers' replies**, only if you use an application address from us or set up a rule that forwards them to us. See section 4a.
- **Payments.** If you subscribe, our payment processor handles your card details. We keep a customer id and your plan.
- **Technical data.** Security logs and error reports with personal data removed, plus basic device and browser information needed to keep the service secure.
- **Mobile app data**, only if you use the app:
  - the name you give the phone, its platform and app version, and the public half of a key the phone keeps in its secure hardware, which we use to check that sign-in requests come from that phone;
  - a push token from Apple or Google, if you turn on notifications;
  - app health events (counts, timings and error codes from a fixed list) that carry no text and are not linked to your account;
  - recordings for voice practice, only while you practice (see section 6).

## 2. How we use it

We use your data to:

- provide the features you use: matching jobs, preparing and submitting applications when you ask, and organizing your job-search email;
- keep the service secure and prevent abuse;
- comply with law.

We do not sell your personal data. We do not use it for advertising. Some features use AI models: matching, drafting answers from your own experience, and classifying email. Those models run through our providers' business APIs, and the providers may not train models on our customers' data. We do not use your data to train AI models.

## 3. Who we share it with

- **Employers you apply to.** We send them the application you approved. Automatic submission is off by default and runs only within the limits you set.
- **Service providers that run Autopilot for us:**
  - Amazon Web Services: hosting, storage, encryption keys, speech transcription;
  - Anthropic: AI models;
  - Voyage AI: search embeddings of job text and your profile facts;
  - WorkOS: sign-in;
  - Stripe: payments;
  - Sentry: error reports with personal data removed;
  - Apple and Google: delivering notifications to the mobile app. A notification carries only its type and an id, never job, company or email text; the app fetches the details from us;
  - our email and notification provider.
    They process data only on our instructions, under contracts. The current list, with what each can see and where, is in [Subprocessors](subprocessors.md).
- **Legal and safety.** We share data when the law requires it, or to protect users and the service.
- **Business transfers.** In a merger or sale we will give notice first. For Google user data, we will ask for your consent first.

## 4. Google user data (Gmail)

This section explains how Autopilot handles data received through Google APIs when you connect a Gmail account.

**What we access.** With your permission, Autopilot uses the Gmail scope `gmail.modify` to:

- read new messages that arrive in your inbox after you connect;
- add labels to them;
- when you turn on active mode, move confirmed rejections and application receipts out of your inbox.

We do not read mail from before you connected. Autopilot never deletes, sends, forwards or drafts email. It never moves interview, assessment or recruiter messages out of your inbox, and it never touches verification codes.

**How we use it.**

- We use Gmail data only to provide the inbox organization feature you can see in Autopilot: labels, archive, the activity log and undo.
- To classify a message that fixed rules cannot sort, we send a shortened excerpt to Anthropic, our AI provider, for a category label. The excerpt contains:
  - the sender's domain;
  - the subject and the start of the body, with email addresses, long numbers, link paths and quoted replies removed.
- Anthropic processes the excerpt only to return the category. Under its commercial terms, Anthropic may not train models on it.

**What we store.** We store:

- your Gmail address;
- an encrypted access credential;
- for each message we sort: Gmail's message and thread ids, the sender's domain, the category, how it was decided, the action taken, and the label changes needed to undo it.

We never store the subject, the body or the sender's address of any message. We do not let people read your email. Our support staff can see only the category and action history, and only after you grant time-limited access.

**What we never do.** We never use Gmail data for advertising. We never sell or transfer it to data brokers. We never use it to create, train or improve AI or machine-learning models.

**How long we keep it, and how to delete it.**

- Sorting history is kept for up to 18 months, and undo information for 30 days.
- When you disconnect Gmail in Autopilot, we revoke our access at Google and delete the stored credential and all sorting history.
- You can also remove access at any time at https://myaccount.google.com/permissions. Our next sync then stops, and you can delete the history by disconnecting in Autopilot.
- Deleting your Autopilot account deletes all of it.

**Limited Use.** Autopilot's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## 4a. Employers' replies that reach us by email

> **DRAFT for T-1013.** This describes something that is not offered yet. The sentences about the 7-day copy and about mail after an account closes wait for a decision and for counsel.

You can apply with an address from us, or with your own address and a rule in your mailbox that forwards a copy to us. No Google account access is involved in either.

**What we do with a message.** We sort it, for example as an interview request or a rejection, and update your application. You can undo that. If it came to an address from us, we send it on to your own inbox. If your rule forwarded it, we send nothing. If fixed rules cannot sort a message and you have allowed AI, we send a shortened excerpt to Anthropic for a category, as described in section 4.

**What we never do.** We do not open links or attachments. We do not read, use or show sign-in codes or password resets from employers; we only pass them on. Nobody on our staff reads your mail. We do not use it for advertising or to train AI models.

**How long we keep it.**

- The message as we received it: until it is sorted or sent on, normally a few minutes. If your own rule forwarded it, 7 days at most.
- A message to an address from us that we hold back or cannot deliver, for example because it looks like spam: we tell you which domain sent it and on which day it goes. You then have 7 days to have it sent to you. We keep it encrypted, and nobody can read it with us. That is normally 14 days at most, and longer only when our notice to you was late.
- If it came to an address from us, a text copy that only you can open: 7 days.
- The category, the sender's domain, the time and the application it belongs to: 18 months.
- Mail that your rule forwards by mistake and that is not addressed to your job address: we discard it without storing it.

**When you leave.** You choose whether we keep forwarding mail for 12 months or stop at once. To keep forwarding, we store your address and nothing else about you. We never give an address to another person. To make sure of that, we keep a scrambled form of it that does not say whose it was.

## 5. Security

Data is encrypted in transit and at rest. Sensitive fields and access credentials use separate encryption keys managed in AWS KMS. Access inside our systems is limited per user and audited. Our Gmail integration is assessed every year under Google's Cloud Application Security Assessment (CASA).

On your phone, the mobile app keeps your data in memory only and stores nothing but its sign-in credential and two settings, in the phone's secure storage, which is excluded from backups. Sensitive answers are hidden until you choose to show them and hide again after two minutes. You can lock the app with Face ID, a fingerprint or your passcode.

## 6. Retention

We keep account data while your account is open. Voice practice recordings are deleted from your phone once each answer is sent or abandoned, and from our systems within 24 hours. Specific limits apply to some data, for example email sorting history (18 months), undo information (30 days) and application snapshots. When you delete your account, we delete your data, or make it unreadable by destroying its encryption key. We keep only what the law requires, such as billing records.

## 7. Your choices and rights

You can:

- see and edit your profile;
- export your data;
- disconnect Gmail;
- see the phones signed in to your account and sign any of them out;
- turn off automatic applying;
- delete your account at any time in Settings.

Depending on where you live, you may have rights to access, correct, delete or port your data, and to opt out of certain processing. Contact us to use them. We do not sell or "share" personal data for cross-context advertising.

## 8. Children

Autopilot is not for anyone under [minimum age, confirm with counsel], and we do not knowingly collect their data.

## 9. Changes

We will post changes here and, for material changes, tell you in the product or by email before they take effect.

## 10. Contact

[Company legal name], [postal address]. Email: [privacy contact address on our domain].
