/** Test doubles for the discovery fetch stack (T-301). */
import { Readable } from 'node:stream';
import type { ResolvedAddress, Resolver } from '../net-policy.js';
import type { Transport, TransportRequest } from '../transport.js';

export const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

/** Resolver answering from a table; unknown hosts get a public documentation-free address. */
export function tableResolver(table: Readonly<Record<string, readonly string[]>> = {}): Resolver {
  return (host) => {
    const answers = table[host] ?? ['93.184.216.34'];
    return Promise.resolve(
      answers.map((address): ResolvedAddress => ({
        address,
        family: address.includes(':') ? 6 : 4,
      })),
    );
  };
}

export interface FakeResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: Buffer | string | (() => Readable);
}

/** Transport answering from a function; records every request it receives. */
export function fakeTransport(answer: (req: TransportRequest) => FakeResponse): Transport & {
  readonly requests: TransportRequest[];
} {
  const requests: TransportRequest[] = [];
  const t: Transport = (req) => {
    requests.push(req);
    const r = answer(req);
    const body =
      typeof r.body === 'function'
        ? r.body()
        : Readable.from(r.body === undefined ? [] : [Buffer.from(r.body)]);
    return Promise.resolve({ status: r.status, headers: r.headers ?? {}, body });
  };
  return Object.assign(t, { requests });
}
