"""AI consent disclosure (T-924, docs/design/T-924.md section 2 D2).

The providers come from the subprocessor register: every row with an `ai` entry. This file holds the rest of
the disclosure text and the version.

AI_CONSENT_VERSION is bumped by hand, and only when the disclosure changes in a way that must ask everyone
again: a new AI provider, or a new class of data sent. A typo fix does not bump it. To make that a rule rather
than a habit, AI_CONSENT_DIGESTS records the digest of the rendered disclosure for each version. The check
(docs/security/tools/check.py S7) fails when the rendered disclosure no longer matches the digest of the
current version. To fix the failure you either revert the change, or bump the version and add its digest. If
the change is only wording, update the current version's digest instead and say so in the commit message.

PENDING_COUNSEL stays True until counsel has reviewed this wording (docs/legal/review.json).
"""

AI_CONSENT_VERSION = 1

# sha256 of the canonical JSON of the disclosure (secdocs.ai_disclosure_digest), by version.
AI_CONSENT_DIGESTS = {
    1: "1492d509b5ff73076bad59e0852a86d400e07da1941cfe8980985e91c8a73cd6",
}

PENDING_COUNSEL = True

# What a model or an embedding provider can receive when the user allows AI. Plain sentences.
SENT = [
    "The text of your resume and the facts you confirm about your experience.",
    "Your answers to application questions, your job preferences and the job postings you look at.",
    "Short excerpts of job-search emails, to tell an interview invite from a rejection, when you have connected Gmail.",
    "Your spoken answers in voice interview practice, as audio, until the text is made.",
]

# What is never sent, whatever the answer.
NEVER_SENT = [
    "Self-identification and EEO answers, disability, veteran and criminal-history answers, dates of birth and ID numbers.",
    "Your passwords, sign-in details, payment cards and email login tokens.",
]

# One sentence on how the providers treat the data (the vendors' terms are in the subprocessor register).
RETENTION = (
    "These providers may not train their models on your data, and they keep it only as their agreements with us allow. "
    "If you withdraw, nothing new is sent, and drafts we already made stay yours to delete."
)

# What stops working without consent (design section 6), shown in the disclosure so the choice is informed.
WITHOUT = [
    "Tailored resume and cover letter drafts, AI-written answers and outreach drafts.",
    "AI ranking of job matches (matches fall back to keyword order) and reading your resume for facts.",
    "Interview prep and voice practice.",
]
