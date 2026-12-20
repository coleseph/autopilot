/**
 * `pnpm --filter @autopilot/runner soak [runs]` (default 100): the go-live fixture soak. Prints
 * the report as JSON; exits 1 on any failure or wrong submit. Loopback fixtures only.
 */
import { startFixtureServer } from '@autopilot/fixtures-ats';
import { chromium } from 'playwright';
import { runSoak } from './soak.js';

const runs = Number(process.argv[2] ?? '100');
if (!Number.isInteger(runs) || runs < 1) {
  console.error('usage: soak [runs]');
  process.exit(2);
}
const server = await startFixtureServer();
const browser = await chromium.launch();
try {
  const report = await runSoak({ server, browser, runs });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.failures.length > 0 || report.wrongSubmits > 0 ? 1 : 0;
} finally {
  await browser.close();
  await server.close();
}
