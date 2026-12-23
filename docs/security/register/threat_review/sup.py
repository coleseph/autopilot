"""G8 re-review: supply chain and CI threats (threats.py "Supply chain / CI"), checked against main on 2026-12-23."""

ON = "2026-12-23"
BY = "O3 (signed by the watchdog on the PR)"

REVIEW = {
    "TM-SUP-01": {
        "reviewedOn": ON, "reviewer": BY, "residual": "Low",
        "evidence": [
            "#12/#359 GitHub OIDC to AWS, no stored keys: infra/src/stacks/ci-stack.ts deploySubject "
            "(repo, environment and refs/heads/main); infra/test/staging.test.ts 'has its own stacks, "
            "deploy role and OIDC subject'",
            "#16 gitleaks job in .github/workflows/ci.yml with .gitleaks.toml; secrets come from "
            "Secrets Manager (infra/test/services.test.ts 'keeps secrets out of the plain "
            "environment'). No pre-commit hook is installed; CI is the gate.",
        ],
    },
    "TM-SUP-02": {
        # Stays Medium: a malicious version of a pinned dependency is still possible between scans.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "S5", "dueOn": "first-prod-deploy",
        "evidence": [
            "#16 frozen lockfile in every job; osv-scanner with SLA gate (tools/ci/osv-sla.test.ts "
            "'fails a critical 8 days old', 'fails a high 31 days old'); CycloneDX SBOM per commit "
            "(ci.yml syft); actions pinned by SHA (tools/ci/check-pinned-actions.test.ts 'passes the "
            "real .github directory', 'requires a digest on docker refs')",
            "Provenance: the extension release is attested (#198). The four service images are "
            "attested by digest in their own deploy.yml job (attest-build-provenance, id-token and "
            "attestations write only), and staging and prod promotion verifies each attestation "
            "(signer workflow, main, commit) before copying anything, failing closed "
            "(tools/deploy/workflow.test.ts 'signs provenance for each built image digest in a job "
            "of its own', tools/deploy/promote.test.ts 'fails closed when any image has no valid "
            "attestation'). Open: the first live deploy run, and the pinned ClamAV mirror has no "
            "attestation (pinned by digest in deploy/clamav.ref).",
        ],
    },
    "TM-SUP-03": {
        # Raised to Medium while D-22 lets runners self-merge with 0 required reviews.
        "reviewedOn": ON, "reviewer": BY, "residual": "Medium", "owner": "cole", "dueOn": "first-prod-deploy",
        "evidence": [
            "Deploy trust bound to main and the environment: ci-stack.ts deploySubject; "
            "tools/deploy/deploy.test.ts ordered deploy with rollback; infra/test/promotion.test.ts "
            "registry promotion only from the previous environment",
            ".github/CODEOWNERS on security paths. Open for cole: branch protection is applied by "
            "hand (docs/runbooks/branch-protection.md) and required approving reviews are 0 under "
            "D-22; raise them to 1 before public launch.",
        ],
    },
}
