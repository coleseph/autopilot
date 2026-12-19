/** Site address rules (T-605). Sites live on a separate registrable domain, one label per user. */
const RESERVED = new Set([
  'www',
  'app',
  'api',
  'admin',
  'auth',
  'login',
  'signin',
  'signup',
  'account',
  'accounts',
  'mail',
  'email',
  'support',
  'help',
  'status',
  'billing',
  'pay',
  'secure',
  'security',
  'autopilot',
  'static',
  'cdn',
  'assets',
  'docs',
  'blog',
  'root',
  'dashboard',
  'sites',
]);

export type SlugVerdict = { ok: true; slug: string } | { ok: false; reason: 'format' | 'reserved' };

export function checkSlug(raw: string): SlugVerdict {
  const slug = raw.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/.test(slug) || slug.includes('--')) {
    return { ok: false, reason: 'format' };
  }
  if (RESERVED.has(slug)) return { ok: false, reason: 'reserved' };
  return { ok: true, slug };
}
