/**
 * The web server's logs in a production build (T-817, F-43): a thrown error becomes one structured
 * line whose digest is the reference the person sees, nothing from the error text reaches stdout,
 * and no raw console output is left.
 */
import type { ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, startServer, stdoutLines, waitFor } from './support/harness.js';

let server: ChildProcess;
let base = '';

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  server = startServer(port, { AUTOPILOT_ENV: 'test', AUTOPILOT_E2E_SESSION: '1' });
  await waitFor(base);
}, 120_000);

afterAll(() => {
  server.kill();
});

async function waitForLine(
  match: (l: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    for (const raw of stdoutLines(server)) {
      try {
        const line = JSON.parse(raw) as Record<string, unknown>;
        if (match(line)) return line;
      } catch {
        // not a JSON line: checked separately
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no matching line in: ${stdoutLines(server).join('\n')}`);
}

describe('server errors in a production build', () => {
  it('T-817 AC 1 and 2: a thrown error is one structured line with a digest and a trace id, without its text, and the digest on the page finds it', async () => {
    const res = await fetch(`${base}/e2e-throw`);
    const html = await res.text();
    expect(res.status).toBe(500);
    const line = await waitForLine((l) => l.event === 'web_request_error');
    expect(line).toMatchObject({
      level: 'error',
      service: 'web',
      route: '/e2e-throw',
      routeType: 'render',
      errorClass: 'Error',
    });
    expect(String(line.traceId)).toMatch(/^[0-9a-f]{32}$/);
    const all = stdoutLines(server).join('\n');
    expect(all).not.toContain('PLANTEDSECRET');
    expect(all).not.toContain('jane.doe@example.com');
    expect(all).not.toContain('planted failure');
    expect(html).not.toContain('PLANTEDSECRET');
    // T-817 AC 2: the digest on the page finds that line.
    const shown = /digest\\?":\\?"([^"\\]+)/.exec(html)?.[1];
    expect(shown, `the error page shows a digest: ${html.slice(-600)}`).toBeDefined();
    expect(line.digest).toBe(shown);
  });

  it('T-817 AC 4: every line the server writes after it starts is structured', async () => {
    await fetch(`${base}/e2e-throw`);
    await waitForLine((l) => l.event === 'web_request_error');
    const raw = stdoutLines(server).filter((l) => {
      try {
        JSON.parse(l);
        return false;
      } catch {
        return true;
      }
    });
    // The start-up banner is printed before the server's own code runs; nothing else is.
    expect(raw.filter((l) => !/Next\.js|Local:|Network:|Ready|Starting|▲|✓/.test(l))).toEqual([]);
  });
});
