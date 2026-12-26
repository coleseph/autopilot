/**
 * T-958 operator entry. A live run opens real employers' pages, so it needs `--live` and a contact
 * origin for the crawler's User-Agent; without them it refuses and says why.
 *
 *   pnpm tsx tools/form-census/cli.ts --live --contact-origin https://<our site> \
 *     --urls postings.json --out reports/form-census-YYYY-MM-DD.json [--per-system 200] [--seed 1]
 *
 * `postings.json` is `{ "greenhouse": [url...], "lever": [...], "ashby": [...] }`: application form
 * pages of open postings. See docs/runbooks/zero-click-pilot.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { z } from 'zod';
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
  runCensus,
  systemPolicy,
  sampleSpread,
  type CensusSystem,
} from './census.js';

const Postings = z.object({
  greenhouse: z.array(z.string()).default([]),
  lever: z.array(z.string()).default([]),
  ashby: z.array(z.string()).default([]),
});

function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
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
  const perSystem = Number(flag(args, '--per-system') ?? DEFAULT_PER_SYSTEM);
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
  const robots = new RobotsCache(
    createSafeFetcher({ transport: nodeHttpsTransport(), userAgent }),
    'AutopilotBot',
  );
  const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs });
  const browser = await chromium.launch();
  try {
    const report = await runCensus(sample, {
      page: createReadOnlyPage(browser, { userAgent, policy: systemPolicy }),
      policy: systemPolicy,
      robots,
      limiter,
      today: new Date().toISOString().slice(0, 10),
      progress: (system, outcome) => {
        console.error(`${system}: ${outcome}`);
      },
    });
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
