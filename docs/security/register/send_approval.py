"""Send approval text (T-955, docs/design/T-955.md section 2 D3 and section 3).

This file holds the wording the person reads before they allow automatic sending, and the version. The values
(profiles, limit, fit, companies, answer groups) come from the person's choices; only the fixed text is here.

SEND_APPROVAL_VERSION is bumped by hand, and only when the text changes in a way that must ask everyone again.
A typo fix does not bump it. SEND_APPROVAL_DIGESTS records the digest of the rendered text for each version, and
docs/security/tools/check.py (S8) fails when the rendered text no longer matches the digest of the current
version. To fix the failure you either revert the change, or bump the version and add its digest. If the change
is only wording, update the current version's digest instead and say so in the commit message.

After the first deploy, any change to the approval text must raise SEND_APPROVAL_VERSION, because an approval
stores only the version it was given under, never the text.

PENDING_COUNSEL stays True until counsel has reviewed this wording (docs/legal/review.json).
"""

SEND_APPROVAL_VERSION = 1

# sha256 of the canonical JSON of the text (secdocs.send_approval_digest), by version.
SEND_APPROVAL_DIGESTS = {
    # Replaced by T-1010 (wording of the daily limit line; nothing is deployed, so no approval holds the old text).
    1: "33e643b8cf54bbd8e9d6162120acc63ff471f6a48d28566edb70f65ccef16c5a",
}

PENDING_COUNSEL = True

TITLE = "Send applications for me without asking each time"

INTRO = (
    "When a job matches one of the profiles below, Autopilot fills in the employer's application form and sends it "
    "for you. It does not show you each one first."
)

# The labels of the scope lines, in order. The client fills in the person's values.
LABELS = dict(
    profiles="Profiles",
    # T-1010: the limit counts every application sent that day, the person's own included.
    daily_limit=(
        "Up to this many applications a day, counted across all profiles. "
        "Applications you send yourself count too"
    ),
    min_fit="Only jobs with a fit of at least",
    excluded="Never to these companies",
    answers="Answers it may use",
)

# Closed list: the answer groups a person can allow (design section 3). `default` is the on-by-default flag.
ANSWER_GROUPS = [
    dict(key="contact", default=True, label="Your contact details"),
    dict(key="history", default=True, label="Your work history, education and job preferences"),
    dict(key="eligibility", default=False, label="Your work authorisation and sponsorship answers"),
    dict(key="self_id", default=False, label="Your self-identification choices"),
    dict(key="consents", default=False, label="Privacy, text-message and future-opportunity consents"),
]

ANSWERS_NOTE = (
    "It uses only answers you saved and confirmed, and never guesses an answer to a question about eligibility, "
    "self-identification, disability, veteran status or criminal history."
)

CHECKED = (
    "Every application uses only facts from your experience bank, and is checked before it is sent. If a form asks "
    "you to certify something about that application, or the site's terms need a person, or it shows a check that "
    "asks for something, Autopilot stops and asks you."
)

STOPPING = (
    "You can stop automatic sending at any time in Settings, on the phone or in the extension. Stopping takes "
    "effect at once. An application that is already being sent will finish."
)
