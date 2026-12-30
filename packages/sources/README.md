# @autopilot/sources

Discovery connectors, the SSRF-safe fetch stack and the job URL resolver (T-301). Board connectors (Greenhouse, Lever, Ashby) are in `src/ats` (T-302); normalization, dedupe and enrichment in T-306.

## Fetch stack

Connectors never open sockets. They get a `DiscoveryClient` built by `createDiscoveryRuntime`:

1. **`createSafeFetcher`** (`core/fetcher.ts`, TM-DSC-01/03, AB-04)
   - https only, port 443 only, no userinfo, no IP-literal or internal hostnames (`localhost`, `.internal`, `.local`, single-label names).
   - Every DNS answer must be public unicast: private, loopback, link-local and metadata (169.254.169.254, fd00:ec2::254), CGNAT, documentation, multicast, NAT64, 6to4 and IPv4-mapped ranges are refused. One bad answer refuses the host.
   - The transport connects to the exact address that was checked (`pinnedLookup`), so DNS rebinding can't swap it.
   - Redirects are followed by hand, at most 3, and every hop is checked again.
   - Caps: 5 MiB on the wire and 5 MiB decoded, enforced while streaming (decompression bombs stop at the cap), and 15 s for the whole fetch including redirects.
   - Conditional requests (`etag`, `lastModified`); a 304 has no body.
   - An honest User-Agent naming a contact page is required (`Name/1.0 (+https://…)`).
2. **`HostLimiter` / `politeFetcher`** (`core/politeness.ts`): per-host concurrency (default 2) and minimum spacing between request starts (default 1 s), shared by every board and user on the host. 429 and 503 pause the host for Retry-After (capped at 1 h), or back off exponentially from 30 s. The limiter is per process, so run one discovery worker per host group, or lower the limits per worker.
3. **`RobotsCache`** (`core/robots.ts`): RFC 9309 robots.txt for connectors in `crawl` mode. 4xx allows everything; 5xx or unreachable disallows everything; cached 24 h. Board APIs in `api` mode are documented public APIs and are not crawled.

## Connectors

A `SourceConnector` has `list(board, client)`, optional `fetchDetail(posting, client)`, and a pure `normalize(posting, board)`. Its `source` carries the `TermsFlags` (`@autopilot/contracts`) and a licence/ToS note (ADR-0010); `ConnectorRegistry` refuses a connector without valid flags or a note. `toJobRecord` validates the output with `NormalizedJobSchema` and stamps the source's terms flags on every job record. The database refuses job rows without them (migration 0008).

## Board connectors (`src/ats`, T-302)

`boardConnectors()` returns a registry with Greenhouse, Lever and Ashby, all `api` mode with `public_api` terms flags and a licence note. Each parses the response with a lenient Zod schema (unknown keys kept, wrong types fail the board) and slugs are restricted to `[A-Za-z0-9._-]` before they enter a URL.

- **Greenhouse**: list with `content=true` (entity-escaped HTML description), then per job `questions=true&pay_transparency=true`. A job that 404s between the two calls keeps its list data. Pay ranges of one currency combine into min/max.
- **Lever**: `?mode=json`. An HTML answer with a 200 fails the board as `ConnectorError:not_json`. Only annual salary is kept. EU-hosted sites need the registry to record the region (T-304).
- **Ashby**: `includeCompensation=true`; unlisted jobs are skipped; only the annual Salary component is kept.
- **SmartRecruiters**: pages of 100 (bounded at 50 pages), detail call per posting for the description; an unknown company is 200 with zero results, i.e. an empty board. **Recruitee**: company is a subdomain (single host label only); a wrong slug fails at DNS and is reported as `unknown_company`. **Workable**: widget feed with `details=true`; 404 is `unknown_company` (T-303).
- **FormSchema** (`form-schema.ts`): `connector.formSchema(posting)` is pure and returns the form for ATSs whose API has it (Greenhouse). EEO and demographic questions carry `sensitive: true` (their answers are S3: never logged or sent to a model). A field type we don't know returns `null` (incomplete) instead of a partial schema, so the lane policy sends it to Manual. The shape is local to this package until T-405 moves it into `ats-core`.

Recordings in `src/ats/__tests__/fixtures` are synthetic, built from the documented response shapes; replace them with real captures when the sandbox can reach the vendors.

## Scheduler

`runDiscoveryTick` claims due boards (`BoardStore`), refreshes each with its stored ETag, hands job records to a `JobSink`, and records the outcome. Boards refresh hourly and back off by doubling per consecutive failure, up to a week. Stored error text is only the error class and code. The database implementation lives in `apps/workers/src/discovery` (scope `discovery`).

## Resolver

`resolveJobUrl(url, hint)` is pure and never fetches. It maps Greenhouse, Lever and Ashby URLs (board pages, embeds, API URLs, apply pages) to one canonical posting. `gh_jid` and `ashby_jid` on a company site become an `ats_hint`. LinkedIn, Indeed and Glassdoor URLs return `aggregator` with `fetch: false`, their job id, the title and company the extension captured, and any ATS link nested in the URL's own query string; finding the posting among known ATS jobs is a lookup, not a fetch.

## Tests

- `ssrf.test.ts`: URL and address refusals, mixed DNS answers, pinning, per-hop redirect checks.
- `limits.test.ts`: gzip and brotli bombs, wire and decoded caps, deadlines, conditional requests.
- `politeness.test.ts`: 300 concurrent requests on 3 hosts never exceed the per-host rate or concurrency; Retry-After and backoff.
- `robots.test.ts`, `resolver.test.ts`, `transport.test.ts` (real TLS server with a throwaway cert, pinned address).
- `scheduler.har.test.ts`: recorded-HTTP (HAR 1.2) replay of a synthetic board through the full stack.

## Feeds and the directory import (T-951)

`discoveryConnectors()` is the registry the workers' discovery tick runs with: the six ATS connectors plus the aggregator readers that are on (Hacker News, The Muse, Arbeitnow; Adzuna and USAJOBS stay off until a licence review is recorded). Each reader runs from one `company_boards` row with no company (`discovered_via = 'feed'`, created by `ensureFeedBoards` at the start of every tick), so its jobs go through the same upsert path as the boards, with the source's name, licence note and terms flags. The health pass skips feed boards. The fixture network runs the ATS connectors only.

The directory import is an operator command: `DATABASE_URL=<worker connection> pnpm ops:seed-directory <file>` (JSON or CSV). Run twice, the second run creates nothing; its output carries `DIRECTORY_ATTRIBUTION` (CC BY 4.0), also listed with the other attribution notices.
