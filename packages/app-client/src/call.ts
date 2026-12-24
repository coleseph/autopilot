import type { ClientOptions } from '@autopilot/contracts';
import type { Outcome } from './outcome.js';

/**
 * How a section runs one typed call. Web passes `(fn) => call(deps, fn)`; a phone screen passes
 * `(fn) => run(transport, fn)`. Section API modules take this, so they never see a transport.
 */
export type Call = <T>(fn: (opts: ClientOptions) => Promise<T>) => Promise<Outcome<T>>;
