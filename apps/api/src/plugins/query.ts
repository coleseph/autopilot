/** Query parser that keeps repeated keys as arrays so scalar schemas reject them (ASVS V15.3.7). */
export function parseQuery(raw: string): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of new URLSearchParams(raw)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const prev = out[key];
    out[key] =
      prev === undefined
        ? value
        : Array.isArray(prev)
          ? [...(prev as unknown[]), value]
          : [prev, value];
  }
  return out;
}
