/**
 * `chooseSendRoute` (T-957 D12, with the T-969 in-app rule): the one pure function that says how an
 * application placed as `send` goes out. Rules, in order:
 *
 *   1. A job an employer wrote in the app (`formHost` `autopilot`) always goes `in_app`. It needs
 *      neither a browser nor the runner, and no other route may ever take it (T-969 D3).
 *   2. The extension, when the person has a paired installation seen in the last 10 minutes that is
 *      not paused.
 *   3. The runner, only when its own gate is open and no installation has been seen for 24 hours.
 *   4. Otherwise wait.
 *
 * Input that does not validate waits (fail closed): a wait sends nothing.
 */
import { z } from 'zod';

/** Who hosts the form. Kept equal to ats-core `FORM_HOSTS` by a test there. */
export const SEND_FORM_HOSTS = ['greenhouse', 'lever', 'ashby', 'autopilot'] as const;

export const EXTENSION_FRESH_MS = 10 * 60 * 1000;
export const RUNNER_QUIET_MS = 24 * 60 * 60 * 1000;

export const SendRouteInput = z.strictObject({
  formHost: z.enum(SEND_FORM_HOSTS),
  extension: z
    .strictObject({
      lastSeenAt: z.date(),
      paused: z.boolean(),
    })
    .nullable(),
  /** The runner's own gate (T-959 switch for the runner route, read fresh). */
  runnerOpen: z.boolean(),
  now: z.date(),
});
export type SendRouteInput = z.infer<typeof SendRouteInput>;

export type SendRouteChoice = 'in_app' | 'extension' | 'runner' | 'wait';

export function chooseSendRoute(input: unknown): SendRouteChoice {
  const parsed = SendRouteInput.safeParse(input);
  if (!parsed.success) return 'wait';
  const i = parsed.data;
  if (i.formHost === 'autopilot') return 'in_app';
  const e = i.extension;
  if (e === null) return i.runnerOpen ? 'runner' : 'wait';
  // Milliseconds since the installation was last seen: fresh is the last 10 minutes, not the future.
  const age = i.now.getTime() - e.lastSeenAt.getTime();
  if (age >= 0 && age <= EXTENSION_FRESH_MS && !e.paused) return 'extension';
  return i.runnerOpen && age > RUNNER_QUIET_MS ? 'runner' : 'wait';
}
