"""G8 re-review: inbox threats (threats.py "Inbox"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-INB-01": {
        # Low since CO-18: only the Gmail-only role opens tokens in normal operation.
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#96 infra/test/policy.test.ts 'TM-INB-01: Gmail tokens use a dedicated key; the API can "
            "seal but never open them': 'API role: kms:Encrypt only, bound to the gmail_connections "
            "token context', 'no other statement can decrypt with the credentials key', 'has its own "
            "key'; the privacy workers decrypt only for the deletion revoke ('PrivacyWorkers role: "
            "kms:Decrypt with the token context, for the deletion revoke only')",
            "CO-18 (#472): the decrypting role is GmailWorkers, a Gmail-only ECS service (WORKER_ROLE=gmail): "
            "infra/test/policy.test.ts 'GmailWorkers role: kms:Decrypt on the same key and context "
            "(CO-18)', 'CO-18: the general Workers role has no statement on the credentials key at "
            "all', 'CO-18: the GmailWorkers role holds only its login, the token open and the "
            "log-tamper deny'; apps/workers/src/workflows/roles.test.ts 'only the gmail role claims "
            "the Gmail topics and runs the Gmail poll (CO-18)'; apps/workers/src/runtime/config.test.ts "
            "'the Gmail settings and the credentials key belong to the gmail role only (CO-18)'; "
            "tools/boundaries/boundaries.test.ts 'fails when the gmail role composition reaches "
            "crawler or sources code, even through another module (CO-18)'",
            "Alarm: infra/test/policy.test.ts 'TM-INB-01: alarms on a Decrypt of the credentials key "
            "by any caller but the gmail and privacy workers'; infra/test/services.test.ts 'CO-18: "
            "pages when fewer than one gmail worker task runs for five minutes'",
            "#78 packages/inbox/src/gmail/gmail.int.test.ts 'connects in dry-run with the refresh "
            "token encrypted under the credentials key (AC 1)', 'stops processing at once, then "
            "revokes at Google and purges derived data', 'purges even when Google keeps failing'",
            "Residual (accepted by the watchdog on CO-18): the gmail role still parses hostile email "
            "next to the tokens. Gmail returns parsed JSON parts; packages/inbox decodes them in pure "
            "JS with size, part and depth caps (packages/inbox/src/gmail/gmail.test.ts 'CO-18: "
            "decodes only a bounded prefix of a huge body part, in pure JS', 'CO-18: walks at most "
            "MAX_PARTS parts, so a message with endless parts stays cheap'), with no native parser "
            "and no subprocess. Its database login shares the autopilot_worker grants until CO-28.",
        ],
    },
    "TM-INB-02": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#78 gmail.int.test.ts 'database (every table, LLM ledger included), logs and traces' "
            "and 'Sentry: an error from a failing sync carries no content'; #61 classifier.eval.test.ts "
            "'the classification holds no subject or body text', 'model input carries no addresses, "
            "long numbers or URL paths'",
        ],
    },
    "TM-INB-03": {
        # Stays Medium: a model answer above the threshold can still be wrong on new mail shapes.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "O3", "dueOn": "gmail-ga",
        "evidence": [
            "#61 classifier.eval.test.ts 'AC 1: interview and assessment mail is never classified "
            "rejection or auto-ack', 'never decide wrongly: precision 1.0 on every rule-decided "
            "message', 'AC 3: low confidence leaves mail untouched', 'a failing model leaves mail "
            "untouched', 'no message with failed, missing or forged authentication is archived'",
            "#78 gmail.int.test.ts 'dry run records what it would do and changes nothing', 'active "
            "mode labels and archives only rejections; interviews and codes stay put', 'undo "
            "restores the inbox within 30 days'; gmail.test.ts 'never touches verification codes or "
            "other mail, and never deletes'",
        ],
    },
    "TM-INB-04": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#61 the classifier route has no tools and an enum schema (anthropic-transport.test.ts "
            "'... with no tools or fallbacks'); 'lookalike ATS domains are flagged and never trusted'",
            "Agents only draft: packages/agents/src/__tests__/approval.test.ts 'the request takes "
            "exactly one action id (no bulk approve)', 'only the first approval in a session needs "
            "fresh MFA'; no agent reads email-derived text today.",
        ],
    },
    "TM-INB-05": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#61 classifier.eval.test.ts 'AC 2: verification codes are never actioned and never "
            "reach a model'; #78 gmail.test.ts 'never touches verification codes or other mail, and "
            "never deletes'",
        ],
    },
    "TM-INB-06": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#78 packages/inbox/src/gmail/gmail.test.ts 'checks issuer, audience, service account, "
            "expiry and subscription', 'rejects missing, malformed, unsigned and foreign tokens'; "
            "gmail.int.test.ts 'rejects a forged push and ignores unknown mailboxes', 'one mailbox "
            "per account, one account per mailbox (S3, AB-06)'",
        ],
    },
}
