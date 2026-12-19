/**
 * The go-live soak harness itself (T-409 part 4): one pass over every scenario is clean.
 */
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSoak, SCENARIOS } from './soak.js';

let server: FixtureServer;
let browser: Browser;
beforeAll(async () => {
  server = await startFixtureServer();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await server.close();
});

describe('go-live soak', () => {
  it('one pass over every scenario is clean: no wrong submit, no failure', async () => {
    const report = await runSoak({ server, browser, runs: SCENARIOS.length });
    expect(report.failures).toEqual([]);
    expect(report.wrongSubmits).toBe(0);
    expect(report.clean).toBe(SCENARIOS.length);
  });

  it('covers every challenge kind and a refused gate', () => {
    const kinds = new Set(SCENARIOS.map((s) => s.kind));
    expect(kinds).toEqual(
      new Set(['fillable', 'challenge_before_click', 'challenge_after_click', 'gate_refused']),
    );
  });
});
