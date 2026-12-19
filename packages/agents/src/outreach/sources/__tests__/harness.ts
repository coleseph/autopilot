/** A recording transport and a virtual clock for the outreach crawl tests. No network, no sleeping. */
import { Readable } from 'node:stream';
import type { Clock, Resolver, Transport } from '@autopilot/sources';

export const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

export const resolver: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);

export interface Page {
  readonly status?: number;
  readonly type?: string;
  readonly body?: string;
  readonly location?: string;
}

/** Answers `host + path` from a table; every request is recorded. Unknown pages are 404. */
export function recordingTransport(pages: Readonly<Record<string, Page>>): Transport & {
  readonly requests: { host: string; path: string }[];
} {
  const requests: { host: string; path: string }[] = [];
  const t: Transport = (req) => {
    requests.push({ host: req.url.hostname, path: req.url.pathname });
    const page = pages[`${req.url.hostname}${req.url.pathname}`];
    const status = page?.status ?? (page === undefined ? 404 : 200);
    const headers: Record<string, string> = { 'content-type': page?.type ?? 'text/html' };
    if (page?.location !== undefined) headers['location'] = page.location;
    return Promise.resolve({
      status,
      headers,
      body: Readable.from(page?.body === undefined ? [] : [Buffer.from(page.body)]),
    });
  };
  return Object.assign(t, { requests });
}

export function virtualClock(): Clock & { slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    now: () => now,
    sleep: (ms) => {
      slept.push(ms);
      now += ms;
      return Promise.resolve();
    },
    slept,
  };
}
