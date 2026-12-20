/**
 * Pairing across a browser restart (T-726 §3, D-24, AC 3). A persistent Chromium profile pairs the
 * unpacked extension, is closed and reopened: storage.session is empty again, storage.local holds
 * no secret, the panel says the session ended with one Reconnect button, and reconnecting sends the
 * same install id so the (fake) API replaces the first pairing. Everything stays on loopback.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Worker } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

interface Pairing {
  readonly installationId: string | undefined;
  readonly refreshToken: string;
  revoked: boolean;
}

const pairings: Pairing[] = [];
const exchanges: { installationId?: string }[] = [];
let api: Server;
let extDir = '';
let profileDir = '';
let ctx: BrowserContext | undefined;

async function listen(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString('utf8'), res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${String(port)}` };
}

const token = (n: number) => `rt-${String(n)}-`.padEnd(40, 'x');

beforeAll(async () => {
  const a = await listen((req, body, res) => {
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    };
    const parsed = (body === '' ? {} : JSON.parse(body)) as {
      installationId?: string;
      refreshToken?: string;
    };
    if (req.url === '/v1/auth/extension/token') {
      exchanges.push(parsed);
      // What the real API does inside one transaction after the exchange succeeds (T-726 §3.1).
      for (const p of pairings) {
        if (parsed.installationId !== undefined && p.installationId === parsed.installationId) {
          p.revoked = true;
        }
      }
      const refreshToken = token(pairings.length + 1);
      pairings.push({ installationId: parsed.installationId, refreshToken, revoked: false });
      json(200, { accessToken: `access-${refreshToken}`, refreshToken, expiresIn: 900 });
    } else if (req.url === '/v1/auth/extension/refresh') {
      const p = pairings.find((x) => x.refreshToken === parsed.refreshToken);
      if (p === undefined || p.revoked) {
        json(401, { error: { code: 'unauthenticated', message: 'no', traceId: 't' } });
      } else {
        json(200, { accessToken: 'a2', refreshToken: p.refreshToken, expiresIn: 900 });
      }
    } else {
      json(404, { error: { code: 'not_found', message: 'no', traceId: 't' } });
    }
  });
  api = a.server;
  extDir = mkdtempSync(join(tmpdir(), 'ext-restart-'));
  await buildExtension({
    target: 'test',
    apiOrigin: a.origin,
    appOrigin: 'http://127.0.0.1:9',
    filesOrigin: 'http://127.0.0.1:9',
    version: '0.1.0',
    outDir: extDir,
  });
  profileDir = mkdtempSync(join(tmpdir(), 'ext-restart-profile-'));
});

afterAll(async () => {
  await ctx?.close();
  await new Promise<void>((r) => {
    api.close(() => {
      r();
    });
  });
  rmSync(extDir, { recursive: true, force: true });
  rmSync(profileDir, { recursive: true, force: true });
});

const launch = async (): Promise<{ sw: Worker }> => {
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  return { sw };
};

/** launchWebAuthFlow opens a window the test cannot drive; answer it as the approved web page would. */
const stubAuthFlow = (sw: Worker) =>
  sw.evaluate(() => {
    const g = globalThis as unknown as {
      chrome: { identity: { launchWebAuthFlow: unknown } };
      __pairUrls: string[];
    };
    g.__pairUrls = [];
    Object.defineProperty(g.chrome.identity, 'launchWebAuthFlow', {
      configurable: true,
      value: (o: { url: string }) => {
        g.__pairUrls.push(o.url);
        const u = new URL(o.url);
        return Promise.resolve(
          `${u.searchParams.get('redirect_uri') ?? ''}?code=${'c'.repeat(32)}&state=${u.searchParams.get('state') ?? ''}`,
        );
      },
    });
  });

const dump = (sw: Worker, area: 'local' | 'session') =>
  sw.evaluate(
    (a) =>
      (
        globalThis as unknown as {
          chrome: { storage: Record<string, { get(): Promise<Record<string, unknown>> }> };
        }
      ).chrome.storage[a]?.get() ?? {},
    area,
  );

/** A panel message, sent through the test build's hook as the side panel would send it. */
const panelSend = (sw: Worker, msg: object) =>
  sw.evaluate((m) => {
    const { __autopilotTest, chrome } = globalThis as unknown as {
      __autopilotTest: { handle(raw: object, sender: object): Promise<unknown> };
      chrome: { runtime: { id: string; getURL(p: string): string } };
    };
    return __autopilotTest.handle(m, {
      id: chrome.runtime.id,
      url: chrome.runtime.getURL('sidepanel.html'),
    });
  }, msg);
const pairingState = async (sw: Worker) =>
  (
    (await panelSend(sw, { type: 'panel.state' })) as {
      paired: boolean;
      pairing: { state: string };
    }
  ).pairing.state;

describe('pairing across a browser restart (T-726 AC 3)', () => {
  it('pairs, then after a restart says so and one click reconnects as the same install', async () => {
    const first = await launch();
    await stubAuthFlow(first.sw);
    expect(await pairingState(first.sw)).toBe('never_paired');
    expect(await panelSend(first.sw, { type: 'pair.start' })).toEqual({ ok: true });
    expect(await pairingState(first.sw)).toBe('paired');
    expect(pairings.filter((p) => !p.revoked)).toHaveLength(1);
    const firstToken = pairings[0]?.refreshToken ?? '';

    // Restart the browser on the same profile.
    await ctx?.close();
    const second = await launch();
    expect(await dump(second.sw, 'session')).toEqual({});
    const local = JSON.stringify(await dump(second.sw, 'local'));
    for (const secret of [firstToken, 'c'.repeat(32), 'access-']) {
      expect(local).not.toContain(secret);
    }
    expect(await pairingState(second.sw)).toBe('session_ended');
    await stubAuthFlow(second.sw);
    expect(await panelSend(second.sw, { type: 'pair.start' })).toEqual({ ok: true });
    expect(await pairingState(second.sw)).toBe('paired');
    const urls = await second.sw.evaluate(
      () => (globalThis as unknown as { __pairUrls: string[] }).__pairUrls,
    );
    expect(new URL(urls[0] ?? '').searchParams.get('prompt')).toBe('reconnect');

    // One browser, one live pairing; the first pairing's refresh token is refused.
    expect(exchanges).toHaveLength(2);
    expect(exchanges[0]?.installationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(exchanges[1]?.installationId).toBe(exchanges[0]?.installationId);
    expect(pairings.filter((p) => !p.revoked)).toHaveLength(1);
    const { port } = api.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${String(port)}/v1/auth/extension/refresh`, {
      method: 'POST',
      body: JSON.stringify({ refreshToken: firstToken }),
    });
    expect(res.status).toBe(401);
  });
});
