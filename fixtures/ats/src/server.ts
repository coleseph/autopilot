import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { esc, page } from './html.js';
import { jobIdFor } from './ids.js';
import { MAX_BODY_BYTES, parseBody, type ParsedBody } from './multipart.js';
import { VENDORS, type Variant, type Vendor } from './model.js';
import { json, type Site, type SiteRequest, type SiteResponse } from './site.js';
import { SubmissionStore } from './store.js';
import { buildVariants } from './variants/catalogue.js';
import { createAshby } from './vendors/ashby/index.js';
import { createGreenhouse } from './vendors/greenhouse/index.js';
import { createLever } from './vendors/lever/index.js';

export interface FixtureServer {
  url: string;
  store: SubmissionStore;
  variants: Record<Vendor, Variant[]>;
  /** Hosted application URL for a variant (use `?challenge=` to override its challenge). */
  applyUrl(vendor: Vendor, variantId: string): string;
  close(): Promise<void>;
}

export interface FixtureOptions {
  /** Defaults to an ephemeral port. */
  port?: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self' 'unsafe-inline'; frame-src about:; form-action 'self'",
};

function send(res: ServerResponse, r: SiteResponse): void {
  res.writeHead(r.status, { 'content-type': r.contentType, ...SECURITY_HEADERS });
  res.end(r.body);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Payload too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function indexPage(sites: Site[]): string {
  const body = sites
    .map(
      (s) =>
        `<h2>${esc(s.vendor)}</h2><ul>${s.variants
          .map(
            (v) =>
              `<li><a href="/__fixture/apply/${s.vendor}/${esc(v.id)}">${esc(v.id)}</a> - ${esc(v.title)}</li>`,
          )
          .join('')}</ul>`,
    )
    .join('');
  return page({
    title: 'Autopilot ATS fixtures',
    vendor: 'index',
    body: `<h1>Fake ATS fixtures</h1><p>Local test sites. Nothing here is real.</p>${body}`,
  });
}

export async function startFixtureServer(opts: FixtureOptions = {}): Promise<FixtureServer> {
  const store = new SubmissionStore();
  let origin = '';
  const byVendor = Object.fromEntries(VENDORS.map((v) => [v, buildVariants(v)])) as Record<
    Vendor,
    Variant[]
  >;
  const mk = (v: Vendor) => ({ store, variants: byVendor[v], origin: () => origin });
  const sites: Site[] = [
    createGreenhouse(mk('greenhouse')),
    createLever(mk('lever')),
    createAshby(mk('ashby')),
  ];
  const mounts = new Map(sites.map((s) => [s.vendor as string, s]));

  const applyPath = (vendor: Vendor, variantId: string): string => {
    const id = jobIdFor(vendor, variantId);
    return vendor === 'greenhouse'
      ? `/greenhouse/fixtureco/jobs/${id}`
      : `/${vendor}/fixtureco/${id}/${vendor === 'lever' ? 'apply' : 'application'}`;
  };

  async function route(req: IncomingMessage): Promise<SiteResponse> {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'POST' && method !== 'DELETE')
      throw new HttpError(405, 'Method not allowed');
    const url = new URL(req.url ?? '/', origin);
    const segs = url.pathname.split('/').filter(Boolean);

    if (segs[0] === '__fixture') return admin(method, segs, url);
    if (method === 'DELETE') throw new HttpError(405, 'Method not allowed');
    if (segs.length === 0)
      return { status: 200, contentType: 'text/html; charset=utf-8', body: indexPage(sites) };

    const site = mounts.get(segs[0] ?? '');
    if (!site) throw new HttpError(404, 'Not found');
    let body: ParsedBody | undefined;
    if (method === 'POST') {
      try {
        body = parseBody(await readBody(req), req.headers['content-type'] ?? '');
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, 'Malformed request body');
      }
    }
    const siteReq: SiteRequest = {
      method,
      path: `/${segs.slice(1).join('/')}`,
      query: url.searchParams,
      ...(body ? { body } : {}),
    };
    return site.handle(siteReq) ?? json(404, { error: 'Not found' });
  }

  function admin(method: string, segs: string[], url: URL): SiteResponse {
    const [, area, a, b] = segs;
    if (area === 'health') return json(200, { ok: true });
    if (area === 'submissions') {
      if (method === 'DELETE') {
        store.clear();
        return json(200, { cleared: true });
      }
      const vendor = url.searchParams.get('vendor');
      const variantId = url.searchParams.get('variant');
      const filter: { vendor?: Vendor; variantId?: string } = {};
      if (vendor && (VENDORS as readonly string[]).includes(vendor))
        filter.vendor = vendor as Vendor;
      if (variantId) filter.variantId = variantId;
      return json(200, store.list(filter));
    }
    if (area === 'variants') {
      const out = Object.fromEntries(
        VENDORS.map((v) => [
          v,
          byVendor[v].map((x) => ({
            id: x.id,
            jobId: jobIdFor(v, x.id),
            challenge: x.challenge,
            closed: x.closed,
          })),
        ]),
      );
      return json(200, out);
    }
    if (area === 'apply' && a && b && (VENDORS as readonly string[]).includes(a)) {
      const variant = byVendor[a as Vendor].find((x) => x.id === b);
      if (!variant) throw new HttpError(404, 'Unknown variant');
      return {
        status: 302,
        contentType: 'text/html; charset=utf-8',
        body: applyPath(a as Vendor, b),
      };
    }
    throw new HttpError(404, 'Not found');
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        // Reject foreign Host headers so a rebinding page cannot talk to this server.
        const host = (req.headers.host ?? '').replace(/:\d+$/, '');
        if (host !== '127.0.0.1' && host !== 'localhost')
          throw new HttpError(421, 'Misdirected request');
        const r = await route(req);
        if (r.status === 302) {
          res.writeHead(302, { location: r.body, ...SECURITY_HEADERS });
          res.end();
          return;
        }
        send(res, r);
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500;
        send(res, json(status, { error: e instanceof HttpError ? e.message : 'Internal error' }));
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: origin,
    store,
    variants: byVendor,
    applyUrl: (vendor, variantId) => `${origin}${applyPath(vendor, variantId)}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        }),
      ),
  };
}
