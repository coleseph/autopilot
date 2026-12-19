/**
 * Recorded-HTTP (HAR 1.2 subset) replay for connector tests (T-301). Entries are
 * matched on method, URL and, when present, the If-None-Match request header,
 * so ETag flows can be recorded. Unmatched requests fail the test loudly.
 */
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { Transport, TransportRequest } from '../transport.js';

interface HarHeader {
  name: string;
  value: string;
}
interface HarEntry {
  request: { method: string; url: string; headers: HarHeader[] };
  response: {
    status: number;
    headers: HarHeader[];
    content: { text?: string; encoding?: 'base64' };
  };
}
interface Har {
  log: { entries: HarEntry[] };
}

export function loadHar(path: URL): Har {
  return JSON.parse(readFileSync(path, 'utf8')) as Har;
}

function header(headers: HarHeader[], name: string): string | undefined {
  return headers.find((h) => h.name.toLowerCase() === name)?.value;
}

export function harTransport(har: Har): Transport & { readonly requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const t: Transport = (req) => {
    requests.push(req);
    const entry = har.log.entries.find(
      (e) =>
        e.request.url === req.url.href &&
        e.request.method === 'GET' &&
        header(e.request.headers, 'if-none-match') === req.headers['if-none-match'],
    );
    if (!entry) {
      return Promise.reject(new Error(`no HAR entry for GET ${req.url.href}`));
    }
    const headers: Record<string, string> = {};
    for (const h of entry.response.headers) headers[h.name.toLowerCase()] = h.value;
    const text = entry.response.content.text ?? '';
    const body =
      entry.response.content.encoding === 'base64'
        ? Buffer.from(text, 'base64')
        : Buffer.from(text);
    return Promise.resolve({ status: entry.response.status, headers, body: Readable.from([body]) });
  };
  return Object.assign(t, { requests });
}
