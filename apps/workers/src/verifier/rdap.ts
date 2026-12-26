/**
 * RDAP for the domain's age and registrant (T-966 D3 and D5). The only hosts it may reach are the
 * ones in the checked-in IANA bootstrap file; the domain is only ever a path parameter (build
 * condition 4 on #744). An unknown suffix or an unreachable service is "unavailable", which the
 * rules treat as a `new_domain` flag and never as a lapse.
 */
import { createHash } from 'node:crypto';
import type { Fetcher } from '@autopilot/sources';
import { RDAP_BOOTSTRAP } from './rdap-bootstrap.js';

const SERVICES = RDAP_BOOTSTRAP.services;

/** Host names of the bootstrap services; WORKER_EGRESS_HOSTS lists exactly these. */
export const RDAP_HOSTS: readonly string[] = [
  ...new Set(SERVICES.flatMap(([, urls]) => urls.map((u) => new URL(u).hostname))),
];

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const NEW_DOMAIN_DAYS = 180;

/** The service URL prefix for a domain's suffix, or null when the bootstrap has none. */
export function rdapBaseFor(domain: string): string | null {
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  for (const [tlds, urls] of SERVICES) {
    const url = urls.find((u) => u.startsWith('https://'));
    if (tlds.includes(tld) && url !== undefined) return url.endsWith('/') ? url : `${url}/`;
  }
  return null;
}

export interface RdapFacts {
  /** Domain creation, when the record has a registration event. */
  readonly createdAt: Date | null;
  /** Stable hash of registrant name and creation date; changes when the domain changes hands. */
  readonly fingerprint: string;
  readonly isNew: boolean;
}

interface RdapEvent {
  eventAction?: unknown;
  eventDate?: unknown;
}
interface RdapEntity {
  roles?: unknown;
  vcardArray?: unknown;
}

function registrantName(entities: unknown): string {
  if (!Array.isArray(entities)) return '';
  for (const e of entities as RdapEntity[]) {
    if (!Array.isArray(e.roles) || !e.roles.includes('registrant')) continue;
    const props = Array.isArray(e.vcardArray) ? (e.vcardArray[1] as unknown) : null;
    if (!Array.isArray(props)) continue;
    for (const p of props as unknown[]) {
      if (Array.isArray(p) && p[0] === 'fn' && typeof p[3] === 'string') return p[3].trim();
    }
  }
  return '';
}

/** Reads an RDAP domain object. Null when it is not one we understand. */
export function parseRdap(body: string, now: Date): RdapFacts | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null) return null;
  const obj = json as { events?: unknown; entities?: unknown; objectClassName?: unknown };
  if (obj.objectClassName !== 'domain') return null;
  let createdAt: Date | null = null;
  for (const ev of Array.isArray(obj.events) ? (obj.events as RdapEvent[]) : []) {
    if (ev.eventAction === 'registration' && typeof ev.eventDate === 'string') {
      const d = new Date(ev.eventDate);
      if (!Number.isNaN(d.getTime())) createdAt = d;
    }
  }
  const name = registrantName(obj.entities).toLowerCase();
  const fingerprint = createHash('sha256')
    .update(`${name}|${createdAt?.toISOString() ?? ''}`)
    .digest('hex');
  const ageDays = createdAt === null ? 0 : (now.getTime() - createdAt.getTime()) / 86_400_000;
  return { createdAt, fingerprint, isNew: createdAt === null || ageDays < NEW_DOMAIN_DAYS };
}

/** Looks a domain up. Null when RDAP is unavailable for it. */
export async function lookupRdap(
  domain: string,
  fetcher: Fetcher,
  now: Date,
  signal?: AbortSignal,
): Promise<RdapFacts | null> {
  if (!DOMAIN.test(domain)) return null;
  const base = rdapBaseFor(domain);
  if (base === null) return null;
  try {
    const res = await fetcher(
      { url: `${base}domain/${encodeURIComponent(domain)}`, accept: 'application/rdap+json' },
      signal,
    );
    if (res.status !== 200) return null;
    return parseRdap(res.body.toString('utf8'), now);
  } catch {
    return null;
  }
}
