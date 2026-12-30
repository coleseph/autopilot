/**
 * RDAP for employer verification (T-966 D3, D5, build condition 4 on #744). Used for two things:
 * the registration date (a domain registered under 180 days ago is `new_domain`) and a fingerprint
 * of the registration, so a domain that changed hands lapses at once.
 *
 * Only hosts from the checked-in bootstrap file are contacted, by name; the claimed domain is only
 * ever a path parameter. A missing or unreadable answer is `null`, which the rules treat as a flag.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  createSafeFetcher,
  nodeHttpsTransport,
  type Fetcher,
  type Transport,
} from '@autopilot/sources';
import { RDAP_BOOTSTRAP_DATA } from './rdap-bootstrap.js';

const BootstrapSchema = z.object({
  services: z.array(z.tuple([z.array(z.string().min(1)), z.array(z.url())])),
});
export type RdapBootstrap = z.infer<typeof BootstrapSchema>;

export const RDAP_BOOTSTRAP: RdapBootstrap = BootstrapSchema.parse(RDAP_BOOTSTRAP_DATA);

/** Hosts RDAP may reach; the worker's egress list names exactly these. */
export function rdapHosts(bootstrap: RdapBootstrap = RDAP_BOOTSTRAP): string[] {
  const hosts = bootstrap.services.flatMap(([, urls]) => urls.map((u) => new URL(u).host));
  return [...new Set(hosts)].sort();
}

/** The base URL (ending in `/`) of the server for the domain's top-level domain, or null. */
export function rdapBaseFor(
  domain: string,
  bootstrap: RdapBootstrap = RDAP_BOOTSTRAP,
): string | null {
  const tld = domain.toLowerCase().split('.').at(-1) ?? '';
  for (const [tlds, urls] of bootstrap.services) {
    const url = urls.find((u) => u.startsWith('https://'));
    if (tlds.includes(tld) && url !== undefined) return url.endsWith('/') ? url : `${url}/`;
  }
  return null;
}

export interface RdapResult {
  readonly registeredAt: Date | null;
  /** sha256 of the registration date and registrant name: changes when the domain changes hands. */
  readonly fingerprint: string;
}

const EventSchema = z.object({ eventAction: z.string(), eventDate: z.string() });
const EntitySchema = z.object({
  roles: z.array(z.string()).optional(),
  vcardArray: z.tuple([z.string(), z.array(z.array(z.unknown()))]).optional(),
});
const RdapSchema = z.object({
  events: z.array(EventSchema).optional(),
  entities: z.array(EntitySchema).optional(),
});

function registrantName(entities: z.infer<typeof EntitySchema>[]): string {
  const holder = entities.find((e) => e.roles?.includes('registrant'));
  const fn = holder?.vcardArray?.[1].find((p) => p[0] === 'fn');
  const name = typeof fn?.[3] === 'string' ? fn[3] : '';
  return /redacted/i.test(name) ? '' : name.trim().toLowerCase();
}

/** Reads the parts of an RDAP domain object the rules use; anything else in it is ignored. */
export function parseRdap(body: unknown): RdapResult | null {
  const parsed = RdapSchema.safeParse(body);
  if (!parsed.success) return null;
  const event = parsed.data.events?.find((e) => e.eventAction === 'registration');
  const when = event === undefined ? null : new Date(event.eventDate);
  const registeredAt = when !== null && !Number.isNaN(when.getTime()) ? when : null;
  const registrant = registrantName(parsed.data.entities ?? []);
  const fingerprint = createHash('sha256')
    .update(`${registeredAt?.toISOString() ?? ''}|${registrant}`)
    .digest('hex');
  return { registeredAt, fingerprint };
}

export type RdapLookup = (domain: string) => Promise<RdapResult | null>;

export interface RdapOptions {
  readonly userAgent: string;
  readonly bootstrap?: RdapBootstrap;
  readonly transport?: Transport;
  /** For tests. */
  readonly fetcher?: Fetcher;
}

export function createRdapLookup(options: RdapOptions): RdapLookup {
  const bootstrap = options.bootstrap ?? RDAP_BOOTSTRAP;
  const hosts = new Set(rdapHosts(bootstrap));
  const fetcher =
    options.fetcher ??
    createSafeFetcher({
      transport: options.transport ?? nodeHttpsTransport(),
      userAgent: options.userAgent,
      limits: { maxBytes: 512 * 1024, maxWireBytes: 512 * 1024, timeoutMs: 5000, maxRedirects: 1 },
      allowHost: (host) => hosts.has(host),
    });
  return async (domain) => {
    const base = rdapBaseFor(domain, bootstrap);
    if (base === null) return null;
    try {
      const res = await fetcher({
        url: `${base}domain/${encodeURIComponent(domain)}`,
        accept: 'application/rdap+json, application/json',
      });
      if (res.status !== 200) return null;
      return parseRdap(JSON.parse(res.body.toString('utf8')));
    } catch {
      return null;
    }
  };
}
