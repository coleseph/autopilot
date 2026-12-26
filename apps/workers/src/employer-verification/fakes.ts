/** Test doubles for the verifier's network: a table resolver and a recording transport. */
import { Readable } from 'node:stream';
import type { Resolver, Transport, TransportRequest } from '@autopilot/sources';

export const UA = 'AutopilotBot/1.0 (+https://autopilot.example/bot)';

export function tableResolver(table: Record<string, readonly string[]> = {}): Resolver {
  return (host) =>
    Promise.resolve(
      (table[host] ?? ['93.184.216.34']).map((address) => ({
        address,
        family: address.includes(':') ? (6 as const) : (4 as const),
      })),
    );
}

export interface FakeAnswer {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export function fakeTransport(
  answer: (req: TransportRequest) => FakeAnswer,
): Transport & { readonly requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const t: Transport = (req) => {
    requests.push(req);
    const a = answer(req);
    return Promise.resolve({
      status: a.status,
      headers: a.headers ?? {},
      body: Readable.from(a.body === undefined ? [] : [Buffer.from(a.body)]),
    });
  };
  return Object.assign(t, { requests });
}

/** A syntactically valid claim token (52 base32 characters) and its form in a record. */
export const TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRST';
export const OTHER_TOKEN = 'ZYXWVUTSRQPONMLKJIHGFEDCBA765432ZYXWVUTSRQPONMLKJIHG';
export const record = (token: string): string => `autopilot-verify=${token}`;
