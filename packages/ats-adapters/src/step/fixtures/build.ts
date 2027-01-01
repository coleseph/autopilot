/** Builds a test entry the way the extension builds a content script: one self-contained file. */
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));

export async function bundle(entry: 'entry-step.ts' | 'entry-watch.ts'): Promise<string> {
  return bundleSource(`import './${entry}';`);
}

/** Bundles `source` as if it were a file in this folder; used to plant violations. */
export async function bundleSource(source: string): Promise<string> {
  const out = await build({
    stdin: { contents: source, resolveDir: here, loader: 'ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
  });
  return out.outputFiles[0]?.text ?? '';
}
