/**
 * The system-test fixture server (T-728 part 2a). It listens on 127.0.0.1 only and answers
 * `/<host>/<path>` for the hosts in FIXTURE_NETWORK_HOSTS, the shape `fixtureNetworkFetch` rewrites
 * a vendor request to. Any other first segment is a miss: 404, recorded, never served. The
 * `/objects/*` route belongs to the dev object store, when the harness gives one.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FIXTURE_NETWORK_HOSTS } from '@autopilot/config';
import { BOARD_HOSTS, createBoards, type BoardControls, type BoardVendor } from './boards.js';
import { createFakeGoogle, type GmailControls } from './gmail.js';

/** What the dev object store needs from a request; `DevObjectDir` (packages/files) fits it. */
export interface ObjectDirLike {
  serve(
    method: string,
    url: URL,
    headers: Readonly<Record<string, string | undefined>>,
    body: Uint8Array,
  ): Promise<{ status: number; body?: Uint8Array; headers?: Record<string, string> }>;
}

export interface SystemFixturesOptions {
  /** Serves `/objects/*` (presigned PUT and GET) when given. */
  readonly objectDir?: ObjectDirLike;
  /** Defaults to 0, an ephemeral port. */
  readonly port?: number;
  /** The inbox address the fake Gmail reports; a synthetic one by default. */
  readonly gmailAddress?: string;
}

export interface RecordedRequest {
  readonly host: string;
  readonly method: string;
  readonly path: string;
}

export interface SystemFixtures {
  /** `http://127.0.0.1:<port>`: the value of FIXTURE_NETWORK_ORIGIN. */
  readonly origin: string;
  readonly boards: BoardControls;
  readonly gmail: GmailControls;
  /** Each listed host that was served, with how many requests it got. */
  readonly served: ReadonlyMap<string, number>;
  /** First path segments that were not listed hosts, in order (also `objects` with no object dir). */
  readonly misses: readonly string[];
  /** Every request answered, for assertions on what discovery or the inbox called. */
  readonly requests: readonly RecordedRequest[];
  close(): Promise<void>;
}

const MAX_BODY = 1024 * 1024;
const MAX_OBJECT_BODY = 64 * 1024 * 1024;
const MAX_LOG = 10_000;
const BOARD_VENDORS = new Map<string, BoardVendor>(
  (Object.entries(BOARD_HOSTS) as [BoardVendor, string][]).map(([v, h]) => [h, v]),
);

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function reply(
  res: ServerResponse,
  status: number,
  body?: string | Uint8Array,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function json(
  res: ServerResponse,
  status: number,
  value: unknown,
  extra: Record<string, string> = {},
): undefined {
  reply(res, status, JSON.stringify(value), {
    'content-type': 'application/json; charset=utf-8',
    ...extra,
  });
  return;
}

export async function startSystemFixtures(
  options: SystemFixturesOptions = {},
): Promise<SystemFixtures> {
  const boards = createBoards();
  const google = createFakeGoogle({ address: options.gmailAddress ?? 'persona@mail.fixture.test' });
  const served = new Map<string, number>();
  const misses: string[] = [];
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500);
      else res.destroy();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = (server.address() as AddressInfo).port;
    // A rebinding or proxied request carries another Host; refuse it before routing.
    if (req.headers.host !== `127.0.0.1:${String(port)}`) {
      reply(res, 421);
      return;
    }
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${String(port)}`);
    const segments = url.pathname.split('/');
    const first = (segments[1] ?? '').toLowerCase();

    if (first === 'objects') {
      if (options.objectDir === undefined) {
        misses.push(first);
        reply(res, 404);
        return;
      }
      if (method !== 'GET' && method !== 'PUT') {
        reply(res, 405);
        return;
      }
      const body = await readBody(req, MAX_OBJECT_BODY);
      if (body === null) {
        reply(res, 413);
        return;
      }
      const out = await options.objectDir.serve(method, url, flat(req), body);
      reply(res, out.status, out.body, out.headers);
      return;
    }

    if (!FIXTURE_NETWORK_HOSTS.has(first)) {
      misses.push(first.slice(0, 100));
      reply(res, 404);
      return;
    }
    const vendor = BOARD_VENDORS.get(first);
    // The board APIs are read-only; only Google's token, revoke and Gmail calls are POSTs.
    if (method !== 'GET' && !(method === 'POST' && vendor === undefined)) {
      reply(res, 405);
      return;
    }
    const body = await readBody(req, MAX_BODY);
    if (body === null) {
      reply(res, 413);
      return;
    }
    const path = `/${segments.slice(2).join('/')}`;
    served.set(first, (served.get(first) ?? 0) + 1);
    if (requests.length < MAX_LOG) requests.push({ host: first, method, path });

    if (path === '/robots.txt' && method === 'GET' && vendor !== undefined) {
      reply(res, 200, 'User-agent: *\nAllow: /\n', {
        'content-type': 'text/plain; charset=utf-8',
      });
      return;
    }

    if (vendor !== undefined) {
      const answer = boards.handle(vendor, path);
      if (answer === null) {
        reply(res, 404);
        return;
      }
      if (answer.etag !== undefined && req.headers['if-none-match'] === answer.etag) {
        reply(res, 304, undefined, { etag: answer.etag });
        return;
      }
      json(res, answer.status, answer.body, answer.etag === undefined ? {} : { etag: answer.etag });
      return;
    }

    const out = google.handle({
      host: first,
      method,
      path,
      query: url.searchParams,
      headers: flat(req),
      body: body.toString('utf8'),
    });
    if (out.json === undefined) {
      reply(res, out.status);
      return;
    }
    json(res, out.status, out.json);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  return {
    origin,
    boards,
    gmail: google,
    served,
    misses,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err === undefined) resolve();
          else reject(err);
        });
        server.closeAllConnections();
      }),
  };
}

function flat(req: IncomingMessage): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers)) out[k] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}
