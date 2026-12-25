/**
 * Shared helpers for the per-screen web e2e files (T-720 follow-up). The production build comes
 * from `global-setup.ts`; every file starts its own servers from it and launches its own browser.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { inject } from 'vitest';
import { NAV_SECTIONS } from '../../src/lib/nav.js';

export const CWD = fileURLToPath(new URL('../..', import.meta.url));

export const PAGES = [...NAV_SECTIONS.map((s) => s.href), '/onboarding'];

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => {
        resolve(port);
      });
    });
  });
}

export async function waitFor(url: string): Promise<void> {
  const server = byPort.get(new URL(url).port);
  // Every web e2e file starts its own server at once on a shared runner, so allow a slow start.
  for (let i = 0; i < 500; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      if (server && server.exitCode !== null) {
        throw new Error(
          `server exited with ${String(server.exitCode)} before ${url}: ${stderrOf(server)}`,
        );
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`server did not start at ${url}${server ? `: ${stderrOf(server)}` : ''}`);
}

/** `next start` on the shared production build, with the given environment. */
export function startServer(port: number, env: Record<string, string>): ChildProcess {
  const child = spawn('pnpm', ['exec', 'next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: CWD,
    env: {
      ...process.env,
      ...env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_DIST_DIR: inject('webE2eDist'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks: string[] = [];
  child.stderr.on('data', (d: Buffer) => chunks.push(d.toString()));
  stderrs.set(child, chunks);
  const out: string[] = [];
  child.stdout.on('data', (d: Buffer) => out.push(d.toString()));
  stdouts.set(child, out);
  byPort.set(String(port), child);
  return child;
}

const byPort = new Map<string, ChildProcess>();
const stderrs = new WeakMap<ChildProcess, string[]>();
const stdouts = new WeakMap<ChildProcess, string[]>();

/** Everything a server wrote to stdout so far, line by line (T-817). */
export function stdoutLines(server: ChildProcess): string[] {
  return (stdouts.get(server) ?? [])
    .join('')
    .split('\n')
    .filter((l) => l.trim() !== '');
}

/** What a server wrote to stderr, so a failed start says why. */
function stderrOf(server: ChildProcess): string {
  return (stderrs.get(server) ?? []).join('').slice(-1500);
}

/** The default test server: the fixture session source, as the shell tests always used. */
export async function startDefaultServer(): Promise<{ server: ChildProcess; base: string }> {
  const port = await freePort();
  const base = `http://127.0.0.1:${String(port)}`;
  const server = startServer(port, { AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'test' });
  await waitFor(base);
  return { server, base };
}

/**
 * A page after a server action is still navigating when its heading is already there, and axe's
 * `document-title` rule can run before the title is in the document. Wait for the load, the network to go quiet, and a title.
 */
export async function settled(page: Page): Promise<Page> {
  await page.waitForLoadState('load');
  // The refresh after a server action is a fetch: let it finish, so the document it replaces
  // (and its title) is the one axe scans. A page that never goes quiet is scanned after 5 s.
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
  await page.waitForFunction(() => document.title.trim().length > 0);
  return page;
}
