/**
 * The Android sign job's upload step (T-939 D5). Reads the signed bundle and its recorded SHA-256,
 * and releases it to the internal track. Built-ins only; run with
 *   node --experimental-strip-types tools/mobile-release/play-upload.ts <signed.aab>
 * Env: PLAY_ACCESS_TOKEN (from the Workload Identity step), PLAY_PACKAGE, APP_BUILD_NUMBER.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { uploadToInternal } from './play.ts';

const [file] = process.argv.slice(2);
if (file === undefined) {
  process.stderr.write('usage: play-upload.ts <signed.aab>\n');
  process.exit(2);
}
const bundle = readFileSync(file);
const sha256 = createHash('sha256').update(bundle).digest('hex');
try {
  const got = await uploadToInternal({
    fetch: (url, init) => fetch(url, init),
    token: process.env['PLAY_ACCESS_TOKEN'] ?? '',
    packageName: process.env['PLAY_PACKAGE'] ?? '',
    bundle,
    sha256,
    versionCode: Number(process.env['APP_BUILD_NUMBER'] ?? ''),
  });
  process.stdout.write(`uploaded version code ${String(got.versionCode)}, sha256 ${got.sha256}\n`);
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
}
