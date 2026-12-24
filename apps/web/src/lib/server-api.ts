/**
 * The one place server code turns the incoming request into API call settings (T-725). Cookie
 * forwarding (only `__Host-ap_*`) and the CSRF header live in `api-session.ts` and `support-api.ts`
 * `call()`; every page, action and source gets its settings from here instead of rebuilding the
 * cookie header itself, so there is a single module that reads the request's cookies.
 * `getSession()` (session.ts) is memoised per request with React `cache` on top of these settings,
 * so the layout, the page and the actions share one `GET /v1/auth/me`.
 */
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { signerFor } from './client-assertion.js';
import type { SupportApiDeps } from './support-api.js';

export const serverDeps = cache(async (): Promise<SupportApiDeps> => {
  const jar = await cookies();
  const sign = signerFor(await headers());
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    sign,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
});
