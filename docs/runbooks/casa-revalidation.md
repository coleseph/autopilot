# CASA and Google OAuth annual revalidation (T-513)

Google requires two things at least every 12 months after the assessor's Letter of Validation (LOV):

- reverification of the restricted scope;
- a new CASA security assessment.

Adding a restricted scope can trigger a reassessment early. If revalidation is missed, Google can restrict the app back to the unverified 100-user cap, or revoke access to the scope.

## The reminder

- `docs/security/casa/status.json` holds `letterOfValidationOn` (YYYY-MM-DD). Record it the day the LOV arrives.
- The `casa-revalidation` job in `.github/workflows/scheduled-security.yml` runs `tools/casa/revalidation.ts` daily.
- From 11 months after the LOV, the job opens an issue titled "CASA revalidation due" with the `security` label, or comments on the open one.
- Google also emails the Cloud project's Owners and Editors. Keep at least two people in those roles.

## Steps when the issue opens

1. **Re-read the sources** in `docs/security/casa/README.md`. Google's policy changed during 2025–2026, adding the AI training restriction and the prompt-injection requirement. Update `controls.md` for anything new.
2. **Check scope drift.** We still request only `gmail.modify`. If a new scope was added, update `scope-justification.md` and expect a new assessment.
3. **Refresh evidence:**
   - export the latest CodeQL and Semgrep results;
   - run the ZAP scans against staging (commands in `assessment-evidence.md`);
   - save both under `docs/security/casa/scans/`.
4. **Re-run the security checks:**
   - `python3 docs/security/tools/check.py`;
   - the T-504 no-content test (`packages/inbox/src/gmail/gmail.int.test.ts`);
   - `infra/test/policy.test.ts`.
5. **Update the demo video** if the consent flow or the inbox feature changed. The phone app (T-926) is a second entry point on the same OAuth client and scope, so no re-verification was needed when it shipped; mention it in this reassessment and keep its shots (demo-video.md, shots 9 to 11).
6. **Submit** in the Google Cloud Verification Center, then engage the lab when Google Trust & Safety asks. Google may assign a different assurance level, and an AL2 app stays at AL2.
7. **Record the dates:**
   - `verificationSubmittedOn`, `assuranceLevel` and `lab` as they happen;
   - the new `letterOfValidationOn` when the letter arrives. This restarts the reminder.
   - Close the issue.

## Owners

cole holds the Google Cloud project, the domain and the lab contract. The repository owns the evidence and any remediation.
