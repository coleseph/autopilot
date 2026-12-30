/**
 * T-958 operator entry. A live run opens real employers' pages, so it needs `--live` and a contact
 * origin for the crawler's User-Agent; without them it refuses and says why.
 *
 *   pnpm tsx tools/form-census/cli.ts --live --contact-origin https://<our site> \
 *     --urls postings.json --out reports/form-census-YYYY-MM-DD.json [--per-system 200] [--seed 1]
 *
 * `postings.json` is `{ "greenhouse": [url...], "lever": [...], "ashby": [...] }`: application form
 * pages of open postings. With `--read-forms` it reads the forms with the runner's own parser instead
 * (T-990, CO-6) and reports what was read. See docs/runbooks/zero-click-pilot.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { z } from 'zod';
import type { JsonFetcher } from '../../packages/ats-core/src/adapter.js';
import { crawlerUserAgent } from '../../packages/sources/src/core/crawl-policy.js';
import { createSafeFetcher } from '../../packages/sources/src/core/fetcher.js';
import { HostLimiter } from '../../packages/sources/src/core/politeness.js';
import { RobotsCache } from '../../packages/sources/src/core/robots.js';
import { nodeHttpsTransport } from '../../packages/sources/src/core/transport.js';
import { createReadOnlyPage } from './browser.js';
import {
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_PER_SYSTEM,
  SYSTEMS,
  postingDataPolicy,
  runCensus,
  type CensusDeps,
  systemPolicy,
  sampleSpread,
  type CensusSystem,
} from './census.js';
import { DEFAULT_READ_PER_SYSTEM, runReader, type ReaderDeps } from './reader.js';

const Postings = z.object({
  greenhouse: z.array(z.string()).default([]),
  lever: z.array(z.string()).default([]),
  ashby: z.array(z.string()).default([]),
});

function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

/** GET of a system's public posting data through the crawler's safe fetcher. */
function postingFetcher(fetcher: ReturnType<typeof createSafeFetcher>): JsonFetcher {
  return async (url) => {
    const res = await fetcher({ url });
    return {
      status: res.status,
      json: res.status === 200 ? JSON.parse(res.body.toString('utf8')) : null,
    };
  };
}

function readerDeps(deps: CensusDeps, userAgent: string): ReaderDeps {
  // Its own fetcher, so that a redirect cannot leave the posting data hosts either.
  const data = createSafeFetcher({
    transport: nodeHttpsTransport(),
    userAgent,
    allowHost: (host) => postingDataPolicy.allows('greenhouse', new URL(`https://${host}`)),
  });
  return {
    ...deps,
    http: postingFetcher(data),
    dataPolicy: postingDataPolicy,
    withheld: (system, text) => {
      console.error(`${system}: not named in the report (one employer): ${text}`);
    },
  };
}

export async function main(args: readonly string[]): Promise<number> {
  const contact = flag(args, '--contact-origin');
  const urls = flag(args, '--urls');
  const out = flag(args, '--out');
  if (
    !args.includes('--live') ||
    contact === undefined ||
    urls === undefined ||
    out === undefined
  ) {
    console.error(
      'form-census: a live run needs --live, --contact-origin <https origin>, --urls <file> and --out <file>. ' +
        "It opens real employers' pages (read only, nothing is sent); see docs/runbooks/zero-click-pilot.md.",
    );
    return 2;
  }
  const readForms = args.includes('--read-forms');
  const perSystem = Number(
    flag(args, '--per-system') ?? (readForms ? DEFAULT_READ_PER_SYSTEM : DEFAULT_PER_SYSTEM),
  );
  const seed = Number(flag(args, '--seed') ?? 1);
  const minIntervalMs = Number(flag(args, '--min-interval-ms') ?? DEFAULT_MIN_INTERVAL_MS);
  if (![perSystem, seed, minIntervalMs].every(Number.isFinite) || perSystem < 1) {
    console.error('form-census: --per-system, --seed and --min-interval-ms must be numbers');
    return 2;
  }
  const all = Postings.parse(JSON.parse(readFileSync(urls, 'utf8')));
  const sample = Object.fromEntries(
    SYSTEMS.map((s) => [s, sampleSpread(all[s], perSystem, seed)]),
  ) as Record<CensusSystem, string[]>;

  const userAgent = crawlerUserAgent(contact);
  const fetcher = createSafeFetcher({ transport: nodeHttpsTransport(), userAgent });
  const robots = new RobotsCache(fetcher, 'AutopilotBot');
  const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs });
  const browser = await chromium.launch();
  try {
    const deps = {
      page: createReadOnlyPage(browser, { userAgent, policy: systemPolicy }),
      policy: systemPolicy,
      robots,
      limiter,
      today: new Date().toISOString().slice(0, 10),
      progress: (system: CensusSystem, outcome: string) => {
        console.error(`${system}: ${outcome}`);
      },
    };
    const report = readForms
      ? await runReader(sample, readerDeps(deps, userAgent))
      : await runCensus(sample, deps);
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`form-census: wrote ${out}`);
    return 0;
  } finally {
    await browser.close();
  }
}

if (process.argv[1]?.endsWith('form-census/cli.ts')) {
  process.exitCode = await main(process.argv.slice(2));
}
