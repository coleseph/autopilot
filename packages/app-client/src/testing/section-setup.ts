// The call and fake API a section test runs against. Not exported from the package.
import type { Call } from '../call.js';
import { run } from '../run.js';
import type { Transport } from '../transport.js';
import { createFakeApi } from './fake-api.js';

export const ID = '018f0000-0000-7000-8000-0000000000a1';

export function setup() {
  const api = createFakeApi();
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: api.fetch }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const call: Call = (fn) => run(transport, fn);
  return { api, call };
}
