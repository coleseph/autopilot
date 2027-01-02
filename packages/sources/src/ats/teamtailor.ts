/**
 * Teamtailor job feed connector (T-973). Read only after the terms and robots.txt were read: the
 * note is in `reading-notes.ts`.
 *
 *   list: GET {company}.teamtailor.com/jobs.rss?per_page=50&offset=N   (RSS 2.0, public, no key)
 *
 * The feed is the one Teamtailor's help centre offers for sharing a company's jobs "elsewhere".
 * It is read in `crawl` mode, so robots.txt is checked before every request and a careers site
 * that disallows the feed is not read. The company is a host label, as with Recruitee, so the
 * slug can never point the request at another domain. Applying stays with the person: the
 * source's flags are `manual_only`, because only reading was reviewed.
 */
import { z } from 'zod';
import type {
  BoardRef,
  DiscoveryClient,
  ListResult,
  NormalizedJob,
  RawPosting,
  SourceConnector,
} from '../core/connector.js';
import { FetchPolicyError } from '../core/net-policy.js';
import {
  assertHostLabel,
  ConnectorError,
  defined,
  parseDate,
  readEntries,
  rejectedPart,
} from './common.js';
import { htmlToText } from './html.js';
import { childText, RssError, rssItems, type RssNode } from './rss.js';

export const TEAMTAILOR_SOURCE = 'teamtailor_rss';
export const TEAMTAILOR_TERMS_READ_ON = '2026-12-31';
/** Jobs a page; Teamtailor's default is 100, and 50 keeps a page well under the fetcher's limit. */
export const TEAMTAILOR_PAGE_SIZE = 50;
/** Pages one refresh reads at most (2,000 jobs). A board with more is stored as not complete. */
export const TEAMTAILOR_MAX_PAGES = 40;

const Entry = z.looseObject({
  guid: z.string().min(1).max(200),
  title: z.string().min(1),
  link: z.string().min(1),
  description: z.string().optional(),
  pubDate: z.string().optional(),
  remoteStatus: z.string().optional(),
  locations: z.array(z.string()).max(50),
  department: z.string().optional(),
});
type TeamtailorEntry = z.infer<typeof Entry>;

function locationOf(node: RssNode): string | undefined {
  const city = childText(node, 'tt:city');
  const country = childText(node, 'tt:country');
  const parts = [city, country].filter((x): x is string => x !== undefined);
  return parts.length > 0 ? parts.join(', ') : childText(node, 'tt:name');
}

/** One feed item as a plain object, so the shape check and the quarantine are the usual ones. */
function entryOf(item: RssNode): Record<string, unknown> {
  const locations = item.children
    .filter((c) => c.name === 'tt:locations')
    .flatMap((c) => c.children.filter((l) => l.name === 'tt:location'))
    .map(locationOf)
    .filter((x): x is string => x !== undefined);
  return defined({
    guid: childText(item, 'guid'),
    title: childText(item, 'title'),
    link: childText(item, 'link'),
    description: childText(item, 'description'),
    pubDate: childText(item, 'pubDate'),
    remoteStatus: childText(item, 'remoteStatus'),
    locations,
    department: childText(item, 'tt:department'),
  });
}

async function readPage(
  client: DiscoveryClient,
  host: string,
  offset: number,
  signal: AbortSignal | undefined,
): Promise<RssNode[]> {
  let res;
  try {
    res = await client.fetch(
      {
        url: `https://${host}/jobs.rss?per_page=${String(TEAMTAILOR_PAGE_SIZE)}&offset=${String(offset)}`,
        accept: 'application/rss+xml, application/xml;q=0.9',
      },
      signal,
    );
  } catch (err) {
    if (err instanceof FetchPolicyError && err.code === 'dns_no_answer')
      throw new ConnectorError('unknown_company', 'teamtailor company does not exist');
    throw err;
  }
  if (res.status < 200 || res.status >= 300)
    throw new ConnectorError(
      `http_${String(res.status)}`,
      `teamtailor feed answered ${String(res.status)}`,
    );
  try {
    return rssItems(res.body.toString('utf8'), TEAMTAILOR_PAGE_SIZE);
  } catch (err) {
    if (err instanceof RssError)
      throw new ConnectorError('bad_feed', 'teamtailor feed is not a readable RSS feed');
    throw err;
  }
}

const REMOTE: Readonly<Record<string, NormalizedJob['remoteType']>> = {
  fully: 'remote',
  hybrid: 'hybrid',
  none: 'onsite',
};

/** The job's own page on the company's Teamtailor host, from the numbered path of its link. */
function ownPage(link: string, host: string): string | null {
  const m = /^https:\/\/[^/?#]+(\/jobs\/\d{1,12}(?:-[A-Za-z0-9-]{0,200})?)(?:[?#].*)?$/u.exec(link);
  return m?.[1] === undefined ? null : `https://${host}${m[1]}`;
}

export const teamtailorConnector: SourceConnector = {
  ats: 'teamtailor',
  mode: 'crawl',
  source: {
    key: TEAMTAILOR_SOURCE,
    name: 'Teamtailor job feed',
    licenceNote:
      'Public RSS feed of each company’s careers site (jobs.rss), no key; Teamtailor’s help centre offers it for sharing jobs elsewhere. Terms and robots.txt read 2026-12-31 (reading-notes.ts). Read only where robots.txt allows; applying stays with the person.',
    terms: {
      v: 1,
      source: TEAMTAILOR_SOURCE,
      access: 'crawl',
      automatedApply: 'manual_only',
      attributionRequired: false,
      rawRetentionDays: 90,
      reviewedAt: TEAMTAILOR_TERMS_READ_ON,
    },
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    const host = `${assertHostLabel(board.slug)}.teamtailor.com`;
    const items: RssNode[] = [];
    let complete = false;
    for (let page = 0; page < TEAMTAILOR_MAX_PAGES; page += 1) {
      const got = await readPage(client, host, page * TEAMTAILOR_PAGE_SIZE, signal);
      items.push(...got);
      if (got.length < TEAMTAILOR_PAGE_SIZE) {
        complete = true;
        break;
      }
    }
    const { read, rejected } = readEntries(items.map(entryOf), Entry, 'guid');
    // A feed that repeats a job across pages (one was added while we read) is stored once.
    const seen = new Set<string>();
    const postings: RawPosting[] = [];
    for (const e of read) {
      if (seen.has(e.guid)) continue;
      seen.add(e.guid);
      postings.push({ externalId: e.guid, url: e.link, payload: e });
    }
    return { notModified: false, complete, ...rejectedPart(rejected), postings };
  },

  normalize(posting): NormalizedJob {
    const e = posting.payload as TeamtailorEntry;
    const location = e.locations.slice(0, 3).join('; ').slice(0, 300);
    const status = e.remoteStatus?.toLowerCase() ?? '';
    return defined({
      externalId: e.guid,
      canonicalUrl: e.link,
      title: e.title.slice(0, 300),
      location: location === '' ? undefined : location,
      remoteType: Object.hasOwn(REMOTE, status) ? REMOTE[status] : undefined,
      descriptionText:
        e.description === undefined || e.description === '' ? undefined : htmlToText(e.description),
      postedAt: parseDate(e.pubDate),
    });
  },

  postingUrl(posting, board) {
    const link = (posting.payload as { link?: unknown }).link;
    if (typeof link !== 'string') return null;
    return ownPage(link, `${assertHostLabel(board.slug)}.teamtailor.com`);
  },
};
