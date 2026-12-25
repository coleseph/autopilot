/**
 * The e2e variant's egress guard (T-908 section 3, layer L4). It exists only in builds with
 * `EXPO_PUBLIC_APP_VARIANT=e2e` (see `_layout.tsx`: Metro drops the branch and this module from any
 * other bundle, and `release-bundle.e2e.test.ts` proves it). It wraps `fetch`: a request to any
 * host other than the fake API's is refused, reported to the fake API's violation list through the
 * app's normal API origin (`/v1/__e2e/egress`, a route that exists only in the fake API), and
 * thrown, so the flow's teardown fails. Traffic from native SDKs bypasses JS `fetch`; the CI job's
 * network block and T-936's capture test cover that.
 */
export const E2E_EGRESS_REPORT_PATH = '/v1/__e2e/egress';

function hostOf(input: unknown): string | null {
  const text =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof input === 'object' && input !== null && 'url' in input
          ? String(input.url)
          : String(input);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  try {
    return new URL(text).host;
  } catch {
    return text;
  }
}

export function installE2eEgress(
  apiOrigin: string,
  target: { fetch: typeof fetch } = globalThis,
): void {
  const allowed = new URL(apiOrigin).host;
  const inner = target.fetch.bind(globalThis);
  target.fetch = async (input, init) => {
    const host = hostOf(input);
    if (host === null || host === allowed) return inner(input, init);
    // Report first, then refuse: the host only, never the path or query.
    await inner(`${apiOrigin}${E2E_EGRESS_REPORT_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host }),
    }).catch(() => undefined);
    throw new TypeError(`[e2e-egress] refused ${host}: the e2e variant reaches the fake API only`);
  };
}
