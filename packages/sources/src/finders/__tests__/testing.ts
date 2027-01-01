/** A fake fetcher for finder tests: serves canned answers by address and logs every request. */
import { readFileSync } from 'node:fs';
import type { Fetcher, FetchResult } from '../../core/fetcher.js';

export const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

export interface Canned {
  readonly status?: number;
  readonly body?: string;
  readonly type?: string;
  /** The address the answer came from after redirects; the asked one when absent. */
  readonly finalUrl?: string;
}

export function fakeFetcher(answers: (url: string) => Canned | undefined): {
  fetcher: Fetcher;
  log: string[];
} {
  const log: string[] = [];
  const fetcher: Fetcher = (req) => {
    log.push(req.url);
    const a = answers(req.url) ?? { status: 404, body: '' };
    const res: FetchResult = {
      status: a.status ?? 200,
      url: a.finalUrl ?? req.url,
      notModified: false,
      headers: { 'content-type': a.type ?? 'text/html; charset=utf-8' },
      body: Buffer.from(a.body ?? ''),
      redirects: [],
    };
    return Promise.resolve(res);
  };
  return { fetcher, log };
}
