/**
 * Cache keys (T-912 section 5, point 4). A screen never builds a key string: it calls `keyOf` with
 * the contract's id and its params. The id has the shape `feature.route` and holds no colon, so the
 * first colon always ends the id and two different contracts can never share a key. Params are
 * written with their keys sorted, so the same params in another order give the same key.
 */
const CONTRACT_ID = /^[a-z][A-Za-z0-9]*\.[A-Za-z0-9_]+$/u;

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

export function keyOf(contractId: string, params?: unknown): string {
  if (!CONTRACT_ID.test(contractId)) throw new Error(`not a contract id: ${contractId}`);
  return `${contractId}:${canonical(params)}`;
}
