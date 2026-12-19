# @autopilot/llm-gateway

The only path to any model (doc 04 section 8, T-106). Nothing else in the repository may import
a model SDK: ESLint `no-restricted-imports` blocks it today and T-003's Semgrep rule
`autopilot.model-sdk-outside-gateway` blocks it in CI.

## Using it

```ts
import {
  createGateway,
  createReplayTransport,
  createDbLedger,
  extractRequirements,
} from '@autopilot/llm-gateway';

const gateway = createGateway({
  transport,
  ledger: createDbLedger(data),
  cache,
  traceId: currentTraceId,
});
const { output } = await gateway.run(extractRequirements, { userId: null }, { title, description });
```

`run` throws `LlmGatewayError` with a `code`: `input_invalid`, `never_llm_field`, `over_budget`,
`budget_unavailable`, `refused`, `truncated`, `schema_invalid`, `replay_miss`,
`transport_failed`. Every call, including refused ones, writes one `llm_calls` row (no prompt
or completion text).

## Adding a route

1. Its entry must already be in `src/routing.ts` (model, effort, token ceiling). Only
   `claude-sonnet-5-5` and `claude-opus-5-5` are allowed (ADR-0008).
2. Write the prompt as `prompts/<name>.md`. Its content hash is the prompt version.
3. `defineLlmRoute({ name, prompt, fields, output, cache })`. Each field names its source: a
   register column (`{ column: 'jobs.description_text' }`) or a derived value with an explicit
   class. Registration fails for S3 or never_llm (N) sources, for a `shared` cache unless every
   field is S0, and for a route that reads untrusted (U) text without an injection eval set in
   `evals/injection/`.
4. Record replay fixtures (below) and add the route's tests.

## Modes

| Mode                   | How                                                     | Network                                  |
| ---------------------- | ------------------------------------------------------- | ---------------------------------------- |
| `replay` (default, CI) | serves `fixtures/<route>/<key>.json`                    | none; a missing fixture is `replay_miss` |
| `record`               | `LLM_MODE=record LLM_ALLOW_LIVE=1`, never with `CI` set | live, then writes the fixture            |
| `live`                 | `LLM_MODE=live LLM_ALLOW_LIVE=1`, never with `CI` set   | live                                     |

The fixture key hashes the route, prompt hash, model, effort, max tokens and the canonical
input, so editing a prompt makes its fixtures stale until they are re-recorded. Fixtures marked
`"synthetic": true` were written by hand (no API key in the build sandbox); T-113's nightly eval
replaces them with recorded ones.

## Manual live smoke test

Never in CI. On a developer machine with an API key from the secret manager:

```sh
LLM_MODE=live LLM_ALLOW_LIVE=1 ANTHROPIC_API_KEY=... \
  pnpm exec vitest run packages/llm-gateway/src/__tests__/live.smoke.test.ts
```

It makes one real `extractRequirements` call and checks that the output parses, `usage` is
non-zero and the ledger row's cost matches the pricing table. Without the two variables it is
skipped. To refresh fixtures, use
`LLM_MODE=record` instead and commit the changed files under `fixtures/` with
`"synthetic": false`.

## Safety properties

- **never_llm guard:** `src/register.generated.ts` comes from the T-005 register
  (`python3 -I packages/llm-gateway/scripts/gen_register.py`); a test fails if it is stale.
  Route inputs are strict Zod objects, so undeclared keys are rejected before rendering.
- **Untrusted text** is wrapped in `<untrusted id="<nonce>">` blocks with forged tags
  neutralised, and the system prompt says to treat it as data. Routes have no tools and only
  schema-validated output.
- **Budgets** are checked against the worst-case cost before the call and fail closed:
  per user per UTC day (default $1) and per route per day (default $50).
- **Cache:** `shared` only for all-S0 routes; `per_user` entries are keyed by user id.
- **Refusals:** no server-side `fallbacks`, because every fallback model the API offers for
  Sonnet 5.5 and Opus 5.5 is outside ADR-0008; a refusal is a typed `refused` error and the
  caller sends the work to needs_you.
