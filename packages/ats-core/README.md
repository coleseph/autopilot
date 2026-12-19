# @autopilot/ats-core

The ATS form engine (T-405, doc 04 section 6): adapter interface, FormSchema, field signatures, the pure FillPlan, the two BrowserDrivers, challenge detectors and the real-employer guard.

```
detect(url) -> fetchSchema (API-first) | parseForm(snapshot) (DOM fallback)
  -> plan(schema, FillContext)      pure; unknowns -> needs-you
  -> fill(driver, plan)             extension (DOM driver) or Auto runner (Playwright driver)
  -> verify(driver) -> submit(driver, SubmitGate)
```

| Module                 | What it does                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `form/schema.ts`       | Zod `FormSchema` / `FormField`. No values, ever (TM-EXT-05).                                                                                                                                                      |
| `form/signature.ts`    | `fieldSignature`: ATS + normalized label (or the vendor's fixed name) + control family + options digest. API and DOM sources agree on it.                                                                         |
| `dom/snapshot.ts`      | `captureDomSnapshot`, run in the page by both drivers. Self-contained (no imports or outer references) because Playwright serializes it. Reads no typed values, only `empty`.                                     |
| `dom/challenges.ts`    | reCAPTCHA, hCaptcha, Turnstile, other captchas, email/one-time code prompts, login walls. Any hit stops the run.                                                                                                  |
| `plan/build.ts`        | `buildFillPlan`, pure. Exact option matching, no truncation, required consent never unchecked. S3 rule: an S3 value goes in only from a stored ref whose intent is exactly the field's exact mapping (TM-TLR-03). |
| `run/execute.ts`       | `executeFillPlan`: only plan ops, matched by signature; hidden, zero-size, off-page or clipped controls and ambiguous signatures are never filled (TM-EXT-02); steps through multi-page forms.                    |
| `run/submit.ts`        | `verifyPage`, `submitForm`. Every submit goes through the SubmitGate, which re-checks env, target, challenge and lane at submit time.                                                                             |
| `run/trace.ts`         | Fill traces hold signatures and outcomes, never values. Screenshots mask S3 sections, file inputs, long text and S2/S3 ops (TM-RUN-04).                                                                           |
| `driver/playwright.ts` | Auto runner driver (structural types, no Playwright dependency). Install `installRouteGuard` on the context first.                                                                                                |
| `driver/dom.ts`        | Extension content-script driver: native setters plus input/change events. Cannot screenshot.                                                                                                                      |
| `guard/`               | Real-employer guard (T-008), below.                                                                                                                                                                               |

Not here yet (T-405 part 2): the `field_mappings` signature cache in packages/db and its trust rule (>= 0.95 only after review or k confirmations, AB-16), the worker step that turns `fetchSchema` + T-404 `prepareAnswers` into a FillContext, encrypting stored traces with the user DEK (T-109), and the extension content script wiring.

## Real-employer guard (`src/guard`, T-008)

Nothing outside prod can submit to a real employer. Layers:

- `resolveDeployment` / `currentDeployment`: prod only when the bundler-defined build target (`__AUTOPILOT_BUILD_TARGET__`) is `prod`, `AUTOPILOT_ENV=prod`, and no test/CI marker is set. No env var alone can flip it, and there is no disable switch.
- `createSubmitGate({ laneRecheck })`: the only permission an adapter's `submit` accepts. Non-prod refuses every real target; its only "yes" is `mode: 'fixture'` for loopback fixture hosts (T-007). Prod allows `mode: 'live'` only for https Greenhouse/Lever/Ashby targets, no challenge present, and a lane re-check that returns `auto` at submit time. Every decision is logged with its trace id.
- `installRouteGuard(browserContext)`: Playwright route interception that aborts and logs every request not to a loopback fixture (or data/blob/about). Install it on every test and non-prod browser context.
- Worker egress allowlist lives in `apps/workers/src/net/egress.ts`; the extension's submit-assist build flag in `apps/extension/src/build-flags.ts`.
