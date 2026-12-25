# 06 — Quality: tests, regression, traceability, security, performance

Doc 06 of the main plan applies in full. This adds what is particular to a phone.

## 1. Test layers

| Layer | Runs | Where | Catches |
|---|---|---|---|
| Unit (Vitest) on `packages/app-client`, 90% branch coverage | every PR, locally | cloud session and CI | wrong wording, grouping, form rules, outcomes |
| Unit and component (jest-expo) on `apps/mobile`, 80% branch coverage; 90% in `session` and `security` | every PR, locally | cloud session and CI | states, navigation, token handling |
| Contract-true fake API | inside every component and flow test | both | a screen that sends or expects the wrong shape |
| Screenshots at 390 and 430, light, dark, 200% text | every PR | cloud session and CI | visual regressions |
| Maestro on an Android emulator | every PR that touches mobile | CI | native behaviour |
| Maestro on an iOS simulator | main and nightly | CI | iOS-only breaks |
| Full-stack system test with a real build (T-941) | nightly and before release | CI | broken links between phone, API, workers and extension |

**Regression.** Each bug fix starts with a failing test at the lowest layer that shows it. Every screen owns at least one flow that runs on each PR. The release candidate runs every flow on both platforms, on the oldest and newest OS. Retries are off: a flaky test is a bug.

**Flaky tests (T-908).** A mobile job that passes only on a rerun prints a warning and a summary line (`tools/mobile-test/flows/rerun-report.ts`). Whoever sees it opens an issue labelled `flaky` that names the test and the failing attempt's artifact. The next PR that touches that screen must fix it, and a reviewer does not approve that PR while the issue is open. A flaky test is never retried, skipped or quarantined to get green; a flow with `retry:` is refused by `lint-flows.ts`.

**Parity regression.** After T-909, a web change with no mobile row fails CI, so the two can't drift unnoticed.

## 2. Traceability

- Item → PR → commit: `T-9xx: summary`, acceptance list ticked in the PR. `tools/plan/status.py` reports state.
- Web feature → mobile screen → test: `tools/parity.py`, checked by CI once T-909 lands.
- Phone tap → API → worker: error states show the server's trace id, and crash reports carry the last one.
- Rule → evidence: MASVS and threat ids in the security register (T-940).
- Store build → source: the version comes from a tag, with an SBOM and provenance attestation (T-939).

## 3. Security checks

The API stays the authority; the app is treated as hostile. On top of the existing gates:

- authorization matrix over three audiences for every route (T-901, T-906);
- a test that searches app storage, logs and crash data for planted S3 values (T-911);
- lint rules: no WebView, no direct storage or clipboard access, no `console`, no hosts outside the config;
- permissions: camera, contacts, location and photos are never requested. Only microphone, notifications and biometrics are;
- OWASP MASVS control list with evidence (T-940), checked against the built app in T-943.

## 4. Performance budgets

Starting targets [Estimate], measured on release builds. T-938 records the first real numbers and tightens them. Reference phones: a mid-range Android with 4 GB of memory and the oldest iPhone that runs iOS 17.4.

| Budget | Target |
|---|---|
| Cold start to a usable Today screen | under 2.5 s on the Android reference, 1.5 s on the iPhone |
| Opening a screen with cached data | under 200 ms |
| Jobs list with 500 items | under 1% dropped frames |
| Memory after ten minutes of use | under 300 MB |
| Download size | under 40 MB on each store |
| JavaScript bundle | baseline from T-938; at most 5% growth per PR |
| API calls per screen | no more than web makes |
