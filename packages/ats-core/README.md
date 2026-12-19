# @autopilot/ats-core

Adapter interface, FormSchema, field mapping, fill plan.

## Real-employer guard (`src/guard`, T-008)

Nothing outside prod can submit to a real employer. Layers:

- `resolveDeployment` / `currentDeployment`: prod only when the bundler-defined build target (`__AUTOPILOT_BUILD_TARGET__`) is `prod`, `AUTOPILOT_ENV=prod`, and no test/CI marker is set. No env var alone can flip it, and there is no disable switch.
- `createSubmitGate({ laneRecheck })`: the only permission an adapter's `submit` accepts. Non-prod refuses every real target; its only "yes" is `mode: 'fixture'` for loopback fixture hosts (T-007). Prod allows `mode: 'live'` only for https Greenhouse/Lever/Ashby targets, no challenge present, and a lane re-check that returns `auto` at submit time. Every decision is logged with its trace id.
- `installRouteGuard(browserContext)`: Playwright route interception that aborts and logs every request not to a loopback fixture (or data/blob/about). Install it on every test and non-prod browser context.
- Worker egress allowlist lives in `apps/workers/src/net/egress.ts`; the extension's submit-assist build flag in `apps/extension/src/build-flags.ts`.
