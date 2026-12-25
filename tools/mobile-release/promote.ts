/**
 * mobile-promote.yml's one step (T-939 D10/D11). Built-ins only:
 *   node --experimental-strip-types tools/mobile-release/promote.ts
 * Env: PLATFORM (android|ios), STEP, APP_VERSION, APP_BUILD_NUMBER, and
 *   android: PLAY_ACCESS_TOKEN, PLAY_PACKAGE, RECORDED_SHA256
 *   ios: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, ASC_APP_ID
 */
import { ascToken, promoteIos } from './asc.ts';
import { parseStep, promoteAndroid } from './rollout.ts';

const env = (k: string): string => process.env[k] ?? '';

try {
  const step = parseStep(env('STEP'));
  const buildNumber = Number(env('APP_BUILD_NUMBER'));
  const platform = env('PLATFORM');
  if (platform === 'android') {
    const r = await promoteAndroid({
      fetch: (url, init) => fetch(url, init),
      token: env('PLAY_ACCESS_TOKEN'),
      packageName: env('PLAY_PACKAGE'),
      versionCode: buildNumber,
      recordedSha256: env('RECORDED_SHA256'),
      step,
    });
    process.stdout.write(
      `production: ${r.status}${r.userFraction === undefined ? '' : ` at ${String(r.userFraction)}`}\n`,
    );
  } else if (platform === 'ios') {
    const said = await promoteIos({
      fetch: (url, init) => fetch(url, init),
      token: ascToken(env('ASC_KEY_ID'), env('ASC_ISSUER_ID'), env('ASC_KEY_P8')),
      appId: env('ASC_APP_ID'),
      version: env('APP_VERSION'),
      buildNumber,
      step,
    });
    process.stdout.write(`${said}\n`);
  } else {
    throw new Error(`unknown platform ${JSON.stringify(platform)}`);
  }
} catch (e) {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
}
