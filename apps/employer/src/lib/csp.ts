/**
 * Content-Security-Policy and the other response headers of the employer app (T-965 D1). The
 * browser talks only to this origin: pages and actions call the employer API from the server, so
 * `connect-src` is `'self'` and the API origin never appears in the policy. Scripts and styles need
 * the per-request nonce; production never allows `'unsafe-inline'` or `'unsafe-eval'`.
 */
export interface CspOptions {
  readonly nonce: string;
  readonly dev: boolean;
}

/** Two years, subdomains included, no preload. next.config.ts sends it. */
export const HSTS_VALUE = 'max-age=63072000; includeSubDomains';

export function buildCsp({ nonce, dev }: CspOptions): string {
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    [
      'script-src',
      ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ],
    ['style-src', ["'self'", ...(dev ? ["'unsafe-inline'"] : [`'nonce-${nonce}'`])]],
    ['img-src', ["'self'", 'data:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'"]],
    ['worker-src', ["'none'"]],
    ['manifest-src', ["'none'"]],
    ['media-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['frame-src', ["'none'"]],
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
    // Not `no-referrer`: with it a browser sends `Origin: null` on a plain form post, and sign-out and
    // every form pressed before the page's script runs are refused. Other sites still get nothing.
    'referrer-policy': 'same-origin',
    'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
  };
}

/** 128 random bits, base64. Web Crypto, so it runs in the proxy. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
