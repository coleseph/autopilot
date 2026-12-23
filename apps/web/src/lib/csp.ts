/**
 * Content-Security-Policy and the other response headers (docs/plan/05 section 3, T-110 AC 2).
 * Scripts and styles are allowed only with the per-request nonce, never `'unsafe-inline'`.
 * Development adds `'unsafe-eval'` (React's debugging) and inline styles (HMR); production
 * never does, and the tests assert that.
 */
export interface CspOptions {
  readonly nonce: string;
  readonly dev: boolean;
  /** Origin of the Autopilot API, when it differs from the web origin. */
  readonly apiOrigin?: string | undefined;
}

export function buildCsp({ nonce, dev, apiOrigin }: CspOptions): string {
  const connect = ["'self'", ...(apiOrigin ? [apiOrigin] : [])];
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    [
      'script-src',
      ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ],
    ['style-src', ["'self'", ...(dev ? ["'unsafe-inline'"] : [`'nonce-${nonce}'`])]],
    ['img-src', ["'self'", 'data:']],
    ['font-src', ["'self'"]],
    // Instant replay of the answer just recorded plays from a blob URL made in this page (T-602).
    ['media-src', ["'self'", 'blob:']],
    ['connect-src', connect],
    // 'strict-dynamic' makes browsers ignore 'self' in script-src, and a worker falls back to
    // script-src, so the service worker (T-731) needs its own directive. Same origin only.
    ['worker-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ];
  const parts = directives.map(([name, values]) => `${name} ${values.join(' ')}`);
  if (!dev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

export function securityHeaders(): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
  };
}

/** 128 random bits, base64. Uses Web Crypto so it runs in the Edge-style proxy. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
