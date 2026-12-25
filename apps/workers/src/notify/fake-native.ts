/**
 * Fake APNs and FCM transports (T-934 D7). Outside staging and prod these stand in for Apple and
 * Google: they record every request in memory and answer from a script, so contract tests, the
 * worker integration tests and the system test never reach a provider.
 */
import type { ApnsRequest, ApnsResponse, ApnsTransport } from './apns.js';
import type { FcmRequest, FcmResponse, FcmTransport } from './fcm.js';

export interface FakeTransport<Req, Res> {
  readonly requests: Req[];
  /** Answers the next requests in order, then falls back to success. */
  script(...answers: (Res | Error)[]): void;
}

function fake<Req, Res>(
  ok: Res,
): FakeTransport<Req, Res> & {
  readonly transport: (request: Req) => Promise<Res>;
} {
  const requests: Req[] = [];
  const queue: (Res | Error)[] = [];
  return {
    requests,
    script: (...answers) => {
      queue.push(...answers);
    },
    transport: (request) => {
      requests.push(request);
      const next = queue.shift() ?? ok;
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
}

export function fakeApnsTransport(): FakeTransport<ApnsRequest, ApnsResponse> & {
  readonly transport: ApnsTransport;
} {
  return fake<ApnsRequest, ApnsResponse>({ status: 200 });
}

export function fakeFcmTransport(): FakeTransport<FcmRequest, FcmResponse> & {
  readonly transport: FcmTransport;
} {
  return fake<FcmRequest, FcmResponse>({ status: 200 });
}
