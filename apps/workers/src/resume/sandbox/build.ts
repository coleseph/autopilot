/**
 * Bundles the sandbox child into one ESM file (pdf.js, its worker and mammoth included), so the
 * child can run with read access to a single directory. The Lambda image builds the same bundle.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));

export async function buildSandbox(
  outDir: string,
  entry = join(here, 'child.ts'),
): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const outfile = join(outDir, 'sandbox.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'silent',
    // pdf.js references optional native canvas packages it never needs for text.
    external: ['canvas', '@napi-rs/canvas'],
    // Lets bundled CommonJS (mammoth) call require for Node builtins.
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  });
  return outfile;
}
