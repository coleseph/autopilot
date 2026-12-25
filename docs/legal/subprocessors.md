# Subprocessors

<!-- Generated from docs/security/register/subprocessors.py by docs/security/tools/gen.py. Do not edit. -->

These vendors handle personal data to run Autopilot. All data stays in the United States (ADR-0016). Push notices to the mobile app carry no user content and are delivered to the phone by Apple's and Google's own networks. No vendor may train models on your data. Self-identification answers and other S3 data are encrypted with a key specific to your account and are never sent to an AI provider.

| Vendor | What it does | Data it can see | Region | Training and retention |
|---|---|---|---|---|
| Amazon Web Services | Hosting, storage, encryption keys (KMS), email (SES) and speech-to-text (Amazon Transcribe) for voice practice | S0; S1; S2; S3 (encrypted with the user's key; AWS never holds the plaintext key) | United States | Transcribe runs with the AWS AI services opt-out policy in force, so content is not used to improve AWS services (ADR-0019). Per ADR-0016: browser traces and screenshots 30 days; deletion within 30 days with crypto-shredding. |
| Anthropic | AI models for matching, drafting answers from the user's own experience, and email classification | S0; S1; S2 (never S3: self-ID, EEO, disability, veteran, criminal, DOB and IDs are not sent) | United States | Commercial API terms: Anthropic may not train models on our customers' data. As set by the signed DPA. We send no email bodies for storage; classification excerpts are shortened (see the privacy policy section 4). |
| Voyage AI | Search embeddings of job text and profile facts | S0; S1; S2 (profile fact text) | United States | Business API terms: Voyage may not train models on our customers' data. As set by the signed DPA. |
| WorkOS | Sign-in (AuthKit): passkeys, MFA, sessions | S1 (name, email); S2 (sign-in events) | United States (AWS-hosted) | Not applicable: no model training on user data. Account records kept until the account is deleted; deletion follows ADR-0016. |
| Stripe | Payments and invoices (card details go to Stripe Elements and never reach our servers) | S1 (customer id, plan); billing records | United States | Not applicable: no model training on user data. Stripe keeps invoices as the seven-year billing record (T-210); everything else is deleted with the account. |
| Sentry | Error reports, after the redaction layer removes personal data | S0 (redacted payloads only) | United States | Not applicable: no model training on user data. As set by the signed DPA and the project's event retention setting. |
| Apple (Push Notification service) | Delivers notices to the mobile app on iPhone and iPad (T-934) | S2 (the phone's device token); S0 (notice kind, notification id and a fixed message key; never job, company or email text) | United States (Apple Inc.); delivery to the phone runs on Apple's own network | Not applicable: payloads carry no user content. Apple holds an undelivered notice for an offline phone only until it is delivered or expires, keeping the latest per collapse id. We delete the device token when the pairing is revoked or the account is deleted. |
| Google (Firebase Cloud Messaging) | Delivers notices to the mobile app on Android (T-934) | S2 (the phone's registration token); S0 (notice kind, notification id and a fixed message key; never job, company or email text) | United States (Google LLC); delivery to the phone runs on Google's own network | Not applicable: payloads carry no user content. FCM stores an undelivered message only up to its time to live (at most 28 days). We delete the registration token when the pairing is revoked or the account is deleted. |

## Data sources you connect

| Source | What we read | Terms |
|---|---|---|
| Google (Gmail) | Source of the user's own job-search email, read only after the user connects Gmail | Google API Services User Data Policy applies, including its limited-use rules; we never use Gmail data for model training. Tokens are removed on disconnect or account deletion (T-513, T-210). |
