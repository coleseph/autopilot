// A fake API for the section tests: answers each section's routes with minimal valid bodies
// (see `./answers`) and records each request as `METHOD /path`, so a test can check what a call sent.
import { allFakeAnswers } from './answers/index.js';

export interface FakeApi {
  readonly seen: string[];
  readonly bodies: string[];
  readonly fetch: typeof fetch;
}

export function createFakeApi(): FakeApi {
  const seen: string[] = [];
  const bodies: string[] = [];
  const fakeFetch = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input.href);
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    seen.push(key);
    if (typeof init?.body === 'string') bodies.push(init.body);
    const hit = allFakeAnswers.find(([re]) => re.test(key));
    return Promise.resolve(
      new Response(JSON.stringify(hit ? hit[1] : { error: { code: 'not_found' } }), {
        status: hit ? 200 : 404,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { seen, bodies, fetch: fakeFetch as typeof fetch };
}
