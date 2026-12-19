# @autopilot/agents

Agent runner and guardrails (T-607, doc 04 section 13, ADR-0015). Agents draft; the user approves
and sends every message themselves.

## How a run works

- `runAgent(plan, userStart, deps)` runs a plan's steps. A step can do model work through the LLM
  gateway (it reports its cost) and return drafts; it has no way to cause an external effect.
  Each draft (`DraftSpec`: provenance `factIds` required) becomes an `agent_action` in
  `pending_approval` with an `outbound_drafts` row.
- Runs start only from a user's own request (`UserStart`). Scheduled jobs and email-derived signals
  may suggest a run in the UI but never start one, and the database refuses an action that does not
  belong to a running run of the same user (TM-INB-04).
- Budgets per run (steps, model spend, actions; `DEFAULT_BUDGETS`, a plan may only lower them).
- Kill switch per agent type: global flag `agents.kill.<type>` (default `true` = killed). Per-user
  overrides are ignored and a read error counts as killed. The runner checks it before every step,
  so a kill halts runs in flight; the run is marked `killed`, its open actions expire, and approval
  and execution re-check it.

## Approval and execution

- `approveAction` takes exactly one `{ actionId }` (no bulk approve, AB-02). The first approval in a
  session needs MFA from the last 10 minutes (T-103 S3); weekly caps per agent type
  (`WEEKLY_CAPS`); one message per recipient per 30 days. Each approval, rejection and execution
  writes an audit event in the same transaction.
- `executeAction` hands an approved draft to the user's client as a `mailto:` link or text to copy
  and marks it executed. `gmail_send` and `linkedin_share` are refused until their own consent
  and items land.
- Migration 0009 enforces the lifecycle in Postgres: new actions are pending with no approval
  fields, identity fields never change, and `executed` is reachable only from `approved`, so a
  direct UPDATE cannot skip approval.

## Channel verification (checked 2026-12-19)

- **Gmail `gmail.send` is a sensitive scope**, not restricted: it needs Google's sensitive-scope
  OAuth verification but no CASA security assessment. `gmail.modify`, `gmail.compose` and
  `gmail.readonly` are restricted. This matches ADR-0015 (send later, as a separate consent).
  Source: [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).
- **LinkedIn "Share on LinkedIn" (`w_member_social`) is an open, self-serve permission**: it lets
  an authenticated member's posts, comments and likes be made through the official API without
  partner approval. Under ADR-0011, T-606 may use it to publish a post the user approved, one post
  per approval, and never anything else on LinkedIn. Source:
  [Getting access to LinkedIn APIs](https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access).
  T-606 must re-check both before enabling the channel.

## Content agent (`src/content`, T-606)

`contentPlan({ platform, angle }, deps)` drafts one LinkedIn post or blog article from the user's own facts through the gateway route `draftPost` (Sonnet 5.5, medium effort, never cached).

- **Which facts**: only facts that are `isPublic`, not `neverUse` and user-verified (`eligiblePostFacts`), at most 12, and at least 2 are needed. Private facts never reach the prompt.
- **Provenance** (`checkPostProvenance`, runs before a draft exists): every cited fact id was supplied; every number in the post appears in a cited fact; no link, address or @-mention the facts lack; none of the user's banned phrases; platform length limits; a title for blogs; at most 3 hashtags. A failing post fails the run and creates nothing. The full claim validator (T-401) re-checks the stored draft when it lands.
- **Publishing**: the draft is a `post` action on the `copy` channel, so it waits for the user's per-action approval (T-607) and the user posts it themselves. No social API is called. `linkedin_share` stays disabled: LinkedIn's member-share permission is open (see the channel check above), but it needs its own OAuth consent and token storage, which no item has built yet; enabling it means adding that consent flow, then the channel in `ENABLED_CHANNELS`.
- **Blog export** (`exportBlogMarkdown`): an approved blog draft becomes a Markdown file with front matter and `draft: true`, for the portfolio site (T-605). The title is JSON-quoted so it cannot break the front matter.
