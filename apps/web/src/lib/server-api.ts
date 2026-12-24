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
import { renderTraceOf } from './render-trace.js';
import type { SupportApiDeps } from './support-api.js';

export const serverDeps = cache(async (): Promise<SupportApiDeps> => {
  const jar = await cookies();
  const incoming = await headers();
  const sign = signerFor(incoming);
  const renderTrace = renderTraceOf(incoming);
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    sign,
    // T-805: every API call in this render joins the render's trace.
    ...(renderTrace === undefined ? {} : { traceId: () => renderTrace }),
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
});
