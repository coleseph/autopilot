// A recording fake network for the transport contract. It answers like the API: JSON bodies, and the
// error body shape ApiError expects. No real I/O.
export interface Req {
  readonly url: string;
  readonly method: string;
  /** Header names lower-cased. */
  readonly headers: Readonly<Record<string, string>>;
}

export const FILE_ID = '018f0000-0000-7000-8000-0000000000f1';
export const CLEAN_FILE = { fileId: FILE_ID, status: 'clean', purpose: 'resume', sizeBytes: 3 };

const errorBody = (code: string): unknown => ({
  error: { code, message: 'x', traceId: 't', details: [] },
});
export const UNAUTHENTICATED = errorBody('unauthenticated');
export const RATE_LIMITED = errorBody('rate_limited');
export const INTERNAL = errorBody('internal');

export type Handler = (req: Req) => { status: number; body: unknown } | 'network_error';

export interface FakeNetwork {
  readonly requests: Req[];
  readonly fetch: typeof fetch;
  /** Replaces how requests are answered (default: 200 with a clean file). */
  script(handler: Handler): void;
}

/** More requests than any contract case needs: a transport that loops is stopped here. */
const RUNAWAY = 400;

export function createNetwork(): FakeNetwork {
  const requests: Req[] = [];
  let handler: Handler = () => ({ status: 200, body: CLEAN_FILE });
  const fakeFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    const h = init?.headers;
    if (h instanceof Headers) h.forEach((v, k) => (headers[k.toLowerCase()] = v));
    else for (const [k, v] of Object.entries(h ?? {})) headers[k.toLowerCase()] = v;
    const req: Req = {
      url: typeof input === 'string' ? input : input.href,
      method: init?.method ?? 'GET',
      headers,
    };
    requests.push(req);
    if (requests.length > RUNAWAY) return Promise.reject(new Error('runaway transport'));
    const answer = handler(req);
    if (answer === 'network_error') return Promise.reject(new Error('network down'));
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return {
    requests,
    fetch: fakeFetch as typeof fetch,
    script(next) {
      handler = next;
    },
  };
}
