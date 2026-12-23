import { z } from 'zod';

/**
 * In a browser, Zod's first object parse probes `Function("")` to decide whether it may compile
 * a faster parser. Under our CSP (no `unsafe-eval`) the probe is caught and harmless, but the
 * browser still reports a `script-src eval` violation on every page that parses a contract. The
 * client does not need the compiled path, so it opts out and the probe never runs (T-731: a
 * production build must register the service worker with no CSP violation). Servers keep it.
 */
if ('document' in globalThis) z.config({ jitless: true });
