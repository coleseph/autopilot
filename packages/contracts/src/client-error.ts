/**
 * The client error beacon body (T-817): a browser error boundary tells the web server which screen
 * failed, with the error class and the route and nothing else. Strict, so a stray field (a message,
 * a stack, an id) makes the whole body invalid.
 */
import { z } from 'zod';

export const ClientErrorBeacon = z
  .object({
    errorClass: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
    route: z.string().max(200),
  })
  .strict();
export type ClientErrorBeacon = z.infer<typeof ClientErrorBeacon>;
