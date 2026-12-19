/**
 * Container entrypoint (T-409 section 5). Reads three environment values, runs one attempt,
 * reports, and exits. A hard watchdog ends the process after 10 minutes whatever the page does.
 * Exit code 0 means the attempt was reported (whatever its outcome); nonzero means it was not
 * (4: the final report did not land, so the orchestrator's stopped-task path decides).
 */
import { currentDeployment } from '@autopilot/ats-core';
import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import { createAttemptApi } from './api.js';
import { launchBrowser, opener } from './browser.js';
import { runAttempt } from './run.js';

const WATCHDOG_MS = 10 * 60_000;

export async function main(env: Readonly<Record<string, string | undefined>>): Promise<number> {
  const token = env.ATTEMPT_TOKEN;
  const baseUrl = env.ATTEMPT_API_URL;
  if (!token || !baseUrl) return 2;
  const deployment = currentDeployment(env);
  const api = createAttemptApi({ baseUrl, token });
  const timer = setTimeout(() => process.exit(3), WATCHDOG_MS);
  timer.unref();
  const browser = await launchBrowser({ deployment });
  try {
    const { delivered } = await runAttempt({
      api,
      adapters: { greenhouse, lever, ashby },
      open: opener(browser, { deployment }),
      deployment,
    });
    return delivered ? 0 : 4;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === new URL(process.argv[1], 'file:').href) {
  main(process.env).then(
    (code) => process.exit(code),
    () => process.exit(1),
  );
}
