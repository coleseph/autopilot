"""Subprocessor register (T-510 part 2, docs/design/T-510.md section 6).

Source of truth for docs/legal/subprocessors.md (rendered by tools/gen.py). The privacy policy links to
that page. Adding a vendor needs an ADR that checks its region (ADR-0016) and its training and retention
terms (doc 05 section 6); tools/check.py S5 fails when a vendor SDK is in pnpm-lock.yaml with no row here.

Fields:
  name, purpose, dataClasses (classes from data-classification.md), region, adr (file stem in docs/adr, or
  None with adrPending saying what is missing), trainingTerms, retention, dpaSignedOn (ISO date once cole has
  signed the DPA, else None), sdkPackages (lockfile package names or prefixes ending in "/" for scopes; may be
  empty only with sdkNone saying how we reach the vendor without an SDK),
  subprocessor (False for a data source such as Google, which is listed but does not process on our behalf),
  ai (optional, T-924: present only when the vendor is a third-party AI provider the user must consent to,
  as dict(provider=<name shown to the user>, does=<one plain sentence of what it does with their data>);
  these rows are rendered into the consent disclosure by docs/security/tools/secdocs.py).

The terms below state what our plan and policy rely on. cole confirms each against the signed DPA before
launch; dpaSignedOn stays None until then and the launch gate (G5) reads it.
"""

SUBPROCESSORS = [
    dict(
        name="Amazon Web Services",
        purpose="Hosting, storage, encryption keys (KMS), email (SES) and speech-to-text (Amazon Transcribe) for voice practice",
        dataClasses=["S0", "S1", "S2", "S3 (encrypted with the user's key; AWS never holds the plaintext key)"],
        region="United States",
        adr="0001-aws-for-everything",
        trainingTerms="Transcribe runs with the AWS AI services opt-out policy in force, so content is not used to improve AWS services (ADR-0019).",
        retention="Per ADR-0016: browser traces and screenshots 30 days; deletion within 30 days with crypto-shredding.",
        dpaSignedOn=None,
        sdkPackages=["@aws-sdk/"],
        ai=dict(provider="Amazon Transcribe", does="turns the recordings you make in voice interview practice into text"),
        subprocessor=True,
    ),
    dict(
        name="Anthropic",
        purpose="AI models for matching, drafting answers from the user's own experience, and email classification",
        dataClasses=["S0", "S1", "S2 (never S3: self-ID, EEO, disability, veteran, criminal, DOB and IDs are not sent)"],
        region="United States",
        adr="0008-runtime-models-sonnet-opus-only",
        trainingTerms="Commercial API terms: Anthropic may not train models on our customers' data.",
        retention="As set by the signed DPA. We send no email bodies for storage; classification excerpts are shortened (see the privacy policy section 4).",
        dpaSignedOn=None,
        sdkPackages=["@anthropic-ai/"],
        ai=dict(provider="Anthropic", does="reads your resume text, answers and job postings to draft, match and classify on your behalf"),
        subprocessor=True,
    ),
    dict(
        name="Voyage AI",
        purpose="Search embeddings of job text and profile facts",
        dataClasses=["S0", "S1", "S2 (profile fact text)"],
        region="United States",
        adr="0009-voyage-embeddings",
        trainingTerms="Business API terms: Voyage may not train models on our customers' data.",
        retention="As set by the signed DPA.",
        dpaSignedOn=None,
        sdkPackages=["voyageai"],
        ai=dict(provider="Voyage AI", does="turns your profile facts and job postings into search vectors for matching"),
        subprocessor=True,
    ),
    dict(
        name="WorkOS",
        purpose="Sign-in (AuthKit): passkeys, MFA, sessions",
        dataClasses=["S1 (name, email)", "S2 (sign-in events)"],
        region="United States (AWS-hosted)",
        adr="0006-auth-workos-authkit",
        trainingTerms="Not applicable: no model training on user data.",
        retention="Account records kept until the account is deleted; deletion follows ADR-0016.",
        dpaSignedOn=None,
        sdkPackages=["@workos-inc/"],
        subprocessor=True,
    ),
    dict(
        name="Stripe",
        purpose="Payments and invoices (card details go to Stripe Elements and never reach our servers)",
        dataClasses=["S1 (customer id, plan)", "billing records"],
        region="United States",
        adr="0025-billing-with-stripe",
        trainingTerms="Not applicable: no model training on user data.",
        retention="Stripe keeps invoices as the seven-year billing record (T-210); everything else is deleted with the account.",
        dpaSignedOn=None,
        sdkPackages=["stripe"],
        subprocessor=True,
    ),
    dict(
        name="Sentry",
        purpose="Error reports, after the redaction layer removes personal data",
        dataClasses=["S0 (redacted payloads only)"],
        region="United States",
        adr="0020-engineering-defaults",
        trainingTerms="Not applicable: no model training on user data.",
        retention="As set by the signed DPA and the project's event retention setting.",
        dpaSignedOn=None,
        sdkPackages=["@sentry/"],
        subprocessor=True,
    ),
    dict(
        name="Apple (Push Notification service)",
        purpose="Delivers notices to the mobile app on iPhone and iPad (T-934)",
        dataClasses=["S2 (the phone's device token)", "S0 (notice kind, notification id and a fixed message key; never job, company or email text)"],
        region="United States (Apple Inc.); delivery to the phone runs on Apple's own network",
        adr=None,
        adrPending="ADR-0029 point 5 and ADR-0030 choose direct APNs; the vendor ADR that checks region and terms (ADR-0016, doc 05 section 6) is due before the first store build (T-934 part 4).",
        trainingTerms="Not applicable: payloads carry no user content.",
        retention="Apple holds an undelivered notice for an offline phone only until it is delivered or expires, keeping the latest per collapse id. We delete the device token when the pairing is revoked or the account is deleted.",
        dpaSignedOn=None,
        sdkPackages=[],
        sdkNone="APNs HTTP/2 through Node's built-in http2 (T-934 D5); no Apple package.",
        subprocessor=True,
    ),
    dict(
        name="Google (Firebase Cloud Messaging)",
        purpose="Delivers notices to the mobile app on Android (T-934)",
        dataClasses=["S2 (the phone's registration token)", "S0 (notice kind, notification id and a fixed message key; never job, company or email text)"],
        region="United States (Google LLC); delivery to the phone runs on Google's own network",
        adr=None,
        adrPending="ADR-0029 point 5 and ADR-0030 choose direct FCM; the vendor ADR that checks region and terms (ADR-0016, doc 05 section 6) is due before the first store build (T-934 part 4).",
        trainingTerms="Not applicable: payloads carry no user content.",
        retention="FCM stores an undelivered message only up to its time to live (at most 28 days). We delete the registration token when the pairing is revoked or the account is deleted.",
        dpaSignedOn=None,
        sdkPackages=[],
        sdkNone="FCM HTTP v1 over fetch, authenticated by Workload Identity Federation (T-934 D6); no Firebase package. Any Firebase SDK in the lockfile fails S5.",
        subprocessor=True,
    ),
    dict(
        name="Google (Gmail)",
        purpose="Source of the user's own job-search email, read only after the user connects Gmail",
        dataClasses=["S2 (labels and message metadata; no bodies stored)"],
        region="United States",
        adr="0004-gmail-oauth-from-day-one",
        trainingTerms="Google API Services User Data Policy applies, including its limited-use rules; we never use Gmail data for model training.",
        retention="Tokens are removed on disconnect or account deletion (T-513, T-210).",
        dpaSignedOn=None,
        sdkPackages=["googleapis", "google-auth-library"],
        subprocessor=False,
    ),
]
