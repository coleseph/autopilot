/**
 * Request counting for the proxy (T-817). The proxy and `instrumentation.ts` are separate bundles,
 * so the counter travels on `globalThis`, as the data sources do. Without the hook (tests, the edge
 * runtime) counting does nothing.
 */
const KEY = Symbol.for('autopilot.web.countRequest');
type Holder = { [KEY]?: () => void };

export function registerRequestCounter(count: () => void): void {
  (globalThis as Holder)[KEY] = count;
}

export function countRequest(): void {
  (globalThis as Holder)[KEY]?.();
}
