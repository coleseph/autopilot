/**
 * The signed-in user, as the web app's browser would be: the session and CSRF cookies from the dev
 * sign-in, and the generated API client sending them (plus the web Origin) to the API directly.
 */
import { createClient } from '../../packages/contracts/src/index.js';
import { absorb, cookieHeader, PORTS, signInThroughWeb } from '../dev/dev-stack.js';

export const API = `http://localhost:${String(PORTS.api)}`;
export const WEB = `http://localhost:${String(PORTS.web)}`;

export type Api = ReturnType<typeof createClient>;

export async function signIn(): Promise<{ api: Api; jar: Map<string, string> }> {
  const jar = await signInThroughWeb(WEB);
  const api = createClient({
    baseUrl: API,
    validateResponses: true,
    // Like the browser, keep cookies the API sets later (the step-up grant, a rotated CSRF token)
    // and send the current CSRF cookie back as the header, as the web app does.
    fetch: async (input, init) => {
      const csrf = jar.get('__Host-ap_csrf');
      const res = await fetch(input, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          cookie: cookieHeader(jar),
          origin: WEB,
          ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }),
        },
      });
      absorb(jar, res);
      return res;
    },
  });
  return { api, jar };
}
