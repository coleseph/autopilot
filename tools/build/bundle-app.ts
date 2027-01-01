/**
 * Bundles a server app into one ESM file, `apps/<app>/dist/main.js` (T-701 AC 1), so the image
 * runs `node dist/main.js` with no TypeScript loader and no workspace resolution.
 *
 * - Workspace packages export TypeScript source; esbuild compiles and inlines them, and all
 *   third-party code is inlined too (pnpm keeps transitive deps out of the app's node_modules).
 * - Data files a package loads relative to its own source (`new URL('../x/', import.meta.url)`)
 *   are listed in ASSETS: copied to dist/assets/x and the URL is rewritten to match.
 * - `__AUTOPILOT_BUILD_TARGET__` is baked in from BUILD_TARGET (default dev). It is one of the
 *   three signals the submit guard needs before anything counts as prod (T-008).
 *
 * - `dist/healthcheck.mjs` (tools/build/healthcheck.mjs) is copied beside the bundle: the ECS container
 *   health check runs it with the URL to probe, because the runtime image has no shell or curl.
 *
 * Usage: tsx tools/build/bundle-app.ts <api|workers|admin|runner> [--target dev|staging|prod]
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Per app: entry and the package data directories it loads at runtime. */
export const APPS = {
  api: {
    // `migrate.js` is the one-off migrations task (T-702 section 7); it ships in the api image.
    // `employer.js` is the employer API process (T-965 D6), run from the same image as its own service.
    entries: {
      main: 'apps/api/src/main.ts',
      migrate: 'apps/api/src/migrate-main.ts',
      employer: 'apps/api/src/server-employer.ts',
    },
    assets: [
      { pkg: 'packages/db', dir: 'migrations' },
      { pkg: 'packages/intents', dir: 'interview-packs' },
      { pkg: 'packages/intents', dir: 'packs' },
      { pkg: 'packages/llm-gateway', dir: 'prompts' },
    ],
  },
  admin: {
    // apps/admin/public (console CSS and JS) is read from ../public next to dist at runtime.
    entries: { main: 'apps/admin/src/main.ts' },
    assets: [],
  },
  workers: {
    // `mail.js` is the mail service (T-1014), its own process and login; `mail-parse.js` the child that
    // reads one hostile message for it. `forward.js` is the forwarder (T-1016), its own process and login.
    entries: {
      main: 'apps/workers/src/main.ts',
      mail: 'apps/workers/src/mail-main.ts',
      forward: 'apps/workers/src/forward-main.ts',
      'mail-parse': 'apps/workers/src/inbound/parse-child.ts',
    },
    assets: [
      { pkg: 'packages/intents', dir: 'interview-packs' },
      { pkg: 'packages/intents', dir: 'packs' },
      { pkg: 'packages/llm-gateway', dir: 'prompts' },
    ],
  },
  // CO-17: the Auto runner. Playwright is not bundled: it reads its own files (browsers.json, the
  // injected scripts) at runtime, so the image ships it beside the bundle in /app/node_modules.
  runner: {
    entries: { main: 'apps/runner/src/main.ts' },
    assets: [],
    external: ['playwright', 'playwright-core'],
  },
} as const satisfies Record<
  string,
  {
    entries: Record<string, string>;
    assets: readonly { pkg: string; dir: string }[];
    external?: readonly string[];
  }
>;
export type AppName = keyof typeof APPS;

const TARGETS = ['dev', 'staging', 'prod'] as const;

function assetPlugin(assets: readonly { pkg: string; dir: string }[]): Plugin {
  return {
    name: 'autopilot-assets',
    setup(b) {
      b.onLoad({ filter: /\/packages\/[^/]+\/src\/[^/]+\.ts$/ }, (args) => {
        const mine = assets.filter((a) => args.path.includes(`/${a.pkg}/src/`));
        if (mine.length === 0) return undefined;
        let source = readFileSync(args.path, 'utf8');
        let changed = false;
        for (const a of mine) {
          for (const slash of ['/', '']) {
            const from = `new URL('../${a.dir}${slash}', import.meta.url)`;
            if (!source.includes(from)) continue;
            source = source.replaceAll(
              from,
              `new URL('./assets/${a.dir}${slash}', import.meta.url)`,
            );
            changed = true;
          }
        }
        return changed ? { contents: source, loader: 'ts' } : undefined;
      });
    },
  };
}

export async function bundleApp(app: AppName, target: (typeof TARGETS)[number]): Promise<string> {
  const spec = APPS[app];
  const out = `${ROOT}apps/${app}/dist`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(`${out}/assets`, { recursive: true });
  for (const a of spec.assets)
    cpSync(`${ROOT}${a.pkg}/${a.dir}`, `${out}/assets/${a.dir}`, { recursive: true });
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: spec.entries,
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: 'linked',
    legalComments: 'linked',
    // pg's optional native binding is never installed.
    // Optional requires that are never taken: pg's native binding, and DBOS's winston logger, which
    // it loads only with OTLP export on (we keep it off; logs go through packages/observability).
    external: [
      'pg-native',
      'winston',
      'winston-transport',
      ...('external' in spec ? spec.external : []),
    ],
    define: { __AUTOPILOT_BUILD_TARGET__: JSON.stringify(target) },
    // CommonJS dependencies inside an ESM bundle still call require().
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    plugins: [assetPlugin(spec.assets)],
    logLevel: 'warning',
    // Kept beside the bundle so tests can check who imports what (e.g. model SDKs only via the gateway).
    metafile: true,
  });
  cpSync(`${ROOT}tools/build/healthcheck.mjs`, `${out}/healthcheck.mjs`);
  writeFileSync(`${out}/meta.json`, JSON.stringify(result.metafile));
  return `${out}/main.js`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = process.argv[2];
  const flag = process.argv.indexOf('--target');
  const target = flag > 0 ? process.argv[flag + 1] : (process.env['BUILD_TARGET'] ?? 'dev');
  if (!(app !== undefined && app in APPS))
    throw new Error(`unknown app; one of ${Object.keys(APPS).join(', ')}`);
  if (!TARGETS.includes(target as (typeof TARGETS)[number]))
    throw new Error(`unknown target; one of ${TARGETS.join(', ')}`);
  const file = await bundleApp(app as AppName, target as (typeof TARGETS)[number]);
  process.stdout.write(`${file}\n`);
}
