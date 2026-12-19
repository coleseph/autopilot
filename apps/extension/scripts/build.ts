/**
 * Builds the extension for one target (T-408 §3, §10) with esbuild: background.js, one content
 * script per adapter, and manifest.json from `manifestFor`. No minification, so the bundle test
 * can read what ships. Usage:
 *   tsx apps/extension/scripts/build.ts --target test --api http://127.0.0.1:4000 \
 *     --app http://127.0.0.1:3000 --version 0.1.0 [--out dir]
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ADAPTER_HOSTS } from '@autopilot/ats-adapters';
import { build } from 'esbuild';
import { BUILD_TARGETS, type BuildTarget } from '../src/hosts.js';
import { manifestFor } from '../src/manifest.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface BuildOptions {
  readonly target: BuildTarget;
  readonly apiOrigin: string;
  readonly appOrigin: string;
  readonly version: string;
  readonly outDir: string;
}

export async function buildExtension(o: BuildOptions): Promise<string> {
  const manifest = manifestFor({ target: o.target, apiOrigin: o.apiOrigin, version: o.version });
  new URL(o.appOrigin);
  rmSync(o.outDir, { recursive: true, force: true });
  mkdirSync(join(o.outDir, 'content'), { recursive: true });
  const entryPoints: Record<string, string> = {
    background: join(root, 'src/background/main.ts'),
  };
  for (const a of ADAPTER_HOSTS)
    entryPoints[`content/${a.ats}`] = join(root, `src/content/${a.ats}.ts`);
  await build({
    entryPoints,
    outdir: o.outDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome116',
    minify: false,
    treeShaking: true,
    legalComments: 'none',
    logLevel: 'silent',
    define: {
      __AUTOPILOT_BUILD_TARGET__: JSON.stringify(o.target),
      __AUTOPILOT_API_ORIGIN__: JSON.stringify(o.apiOrigin),
      __AUTOPILOT_APP_ORIGIN__: JSON.stringify(o.appOrigin),
    },
  });
  writeFileSync(join(o.outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return o.outDir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      api: { type: 'string' },
      app: { type: 'string' },
      version: { type: 'string', default: '0.1.0' },
      out: { type: 'string' },
    },
  });
  const target = values.target ?? '';
  if (!(BUILD_TARGETS as readonly string[]).includes(target)) throw new Error('--target required');
  if (values.api === undefined || values.app === undefined)
    throw new Error('--api and --app required');
  const out = await buildExtension({
    target: target as BuildTarget,
    apiOrigin: values.api,
    appOrigin: values.app,
    version: values.version,
    outDir: resolve(values.out ?? join(root, 'dist', target)),
  });
  process.stdout.write(`built ${out}\n`);
}
