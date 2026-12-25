/**
 * T-936 D8: turn a phone crash's positions into a readable stack, offline.
 *
 *   pnpm mobile:symbolicate --event '<client.event log line JSON>' --bucket autopilot-prod-mobile-symbols-<account>
 *   pnpm mobile:symbolicate --event '<...>' --map path/to/main.jsbundle.map
 *
 * A crash carries only positions: up to 50 `[bundle, line, column]` triples and the build id (D4).
 * The build's Hermes source maps live in the private symbols bucket under
 * `symbols/<buildId>/<platform>/js/<bundle>.map` (D7): both platforms share a build id, each has its
 * own bundles. With `--bucket` the map is copied with the AWS CLI under
 * the operator's own SSO session (AWS_PROFILE); the API never reads symbols. With `--map` a local map
 * stands for bundle 0 (the device test, T-936 AC 2). Nothing here sends anything anywhere else.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceMapConsumer, type RawSourceMap } from 'source-map';

export const MAX_FRAMES = 50;
const BUILD_ID = /^[0-9a-f]{12}$/u;
const PLATFORMS = ['ios', 'android'] as const;
export type Platform = (typeof PLATFORMS)[number];
const isPlatform = (p: unknown): p is Platform => PLATFORMS.includes(p as Platform);
const BUCKET = /^autopilot-[a-z]+-mobile-symbols-[0-9]{12}$/u;

export type Frame = readonly [bundle: number, line: number, column: number];
export interface Crash {
  readonly buildId: string;
  readonly platform: Platform;
  readonly errorClass: string;
  readonly frames: readonly Frame[];
}

const isIndex = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** Reads one `client.event` log line with `clientEvent: "app.crash"`; throws on anything else. */
export function parseCrash(line: string): Crash {
  const ev = JSON.parse(line) as Record<string, unknown>;
  if (ev['clientEvent'] !== 'app.crash') throw new Error('not an app.crash client.event line');
  const buildId = ev['buildId'];
  if (typeof buildId !== 'string' || !BUILD_ID.test(buildId))
    throw new Error('buildId must be 12 lowercase hex characters');
  const platform = ev['platform'];
  if (!isPlatform(platform)) throw new Error('platform must be ios or android');
  const raw = ev['frames'];
  if (!Array.isArray(raw) || raw.length > MAX_FRAMES)
    throw new Error(`frames must be an array of at most ${String(MAX_FRAMES)} triples`);
  const frames = raw.map((f, i): Frame => {
    if (!Array.isArray(f) || f.length !== 3 || !f.every(isIndex))
      throw new Error(`frame ${String(i)} is not three non-negative integers`);
    return [f[0] as number, f[1] as number, f[2] as number];
  });
  const errorClass = typeof ev['errorClass'] === 'string' ? ev['errorClass'] : 'other';
  return { buildId, platform, errorClass, frames };
}

/** The object key of one bundle's map: the only layout the release upload (T-939) writes. */
export function symbolsKey(buildId: string, platform: Platform, bundle: number): string {
  if (!BUILD_ID.test(buildId) || !isPlatform(platform) || !isIndex(bundle))
    throw new Error('bad build id, platform or bundle');
  return `symbols/${buildId}/${platform}/js/${String(bundle)}.map`;
}

/** Each frame as one stack line; a frame whose bundle has no map, or no mapping, says so. */
export async function symbolicate(
  crash: Crash,
  mapFor: (bundle: number) => RawSourceMap | undefined,
): Promise<string[]> {
  const consumers = new Map<number, SourceMapConsumer | undefined>();
  try {
    const out = [`${crash.errorClass} (${crash.platform} build ${crash.buildId})`];
    for (const [b, l, c] of crash.frames) {
      if (!consumers.has(b)) {
        const raw = mapFor(b);
        consumers.set(b, raw === undefined ? undefined : await new SourceMapConsumer(raw));
      }
      const consumer = consumers.get(b);
      const at = `bundle ${String(b)} ${String(l)}:${String(c)}`;
      // Hermes reports 1-based columns; source-map columns are 0-based.
      const pos = consumer?.originalPositionFor({ line: l, column: Math.max(0, c - 1) });
      if (consumer === undefined) out.push(`    at <${at}, no map>`);
      else if (pos?.source == null) out.push(`    at <${at}, no mapping>`);
      else
        out.push(
          `    at ${pos.name ?? '<anonymous>'} (${pos.source}:${String(pos.line)}:${String(pos.column)})`,
        );
    }
    return out;
  } finally {
    for (const c of consumers.values()) c?.destroy();
  }
}

function arg(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

/** Copies one map from the symbols bucket with the operator's AWS CLI session. */
function fetchMap(
  bucket: string,
  key: string,
  dir: string,
  bundle: number,
): RawSourceMap | undefined {
  const dest = join(dir, `${String(bundle)}.map`);
  try {
    execFileSync('aws', ['s3', 'cp', '--only-show-errors', `s3://${bucket}/${key}`, dest], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  } catch {
    return undefined;
  }
  return JSON.parse(readFileSync(dest, 'utf8')) as RawSourceMap;
}

async function main(argv: readonly string[]): Promise<number> {
  const event = arg(argv, '--event') ?? readFileSync(0, 'utf8');
  const crash = parseCrash(event.trim());
  const local = arg(argv, '--map');
  const bucket = arg(argv, '--bucket');
  if ((local === undefined) === (bucket === undefined)) {
    process.stderr.write('give exactly one of --map <file> or --bucket <symbols bucket>\n');
    return 2;
  }
  if (bucket !== undefined && !BUCKET.test(bucket)) {
    process.stderr.write('--bucket must be autopilot-<env>-mobile-symbols-<account>\n');
    return 2;
  }
  const dir = mkdtempSync(join(tmpdir(), 'symbols-'));
  try {
    const mapFor = (b: number): RawSourceMap | undefined =>
      local !== undefined
        ? b === 0
          ? (JSON.parse(readFileSync(local, 'utf8')) as RawSourceMap)
          : undefined
        : fetchMap(bucket as string, symbolsKey(crash.buildId, crash.platform, b), dir, b);
    process.stdout.write(`${(await symbolicate(crash, mapFor)).join('\n')}\n`);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`)
  process.exitCode = await main(process.argv.slice(2));
