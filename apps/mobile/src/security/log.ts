/**
 * The app's only logger (T-911 R12). It takes an event name and, at most, a closed detail: an id,
 * an enum value or an error's class name, never free text. Every string is checked against a
 * strict shape and then scrubbed with the server's table, so a token, an email or an S3 value
 * cannot pass even by mistake. Release builds print nothing: `console` is stripped at build time
 * and banned by lint, and the sink here is a no-op unless the build is dev.
 */
import { scrubString } from '@autopilot/core/scrub';

const EVENT = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){0,4}$/u;
/** An id, enum value or class name: no spaces, no `@`, at most 64 characters. */
const DETAIL = /^[A-Za-z0-9_.:-]{1,64}$/u;
export const DROPPED = '[dropped]';

export type LogSink = (line: string) => void;

/** Turns an event and detail into the one line that may be emitted, or null when nothing may be. */
export function formatLog(event: string, detail?: string): string | null {
  if (!EVENT.test(event)) return null;
  if (detail === undefined) return event;
  const safe = DETAIL.test(detail) ? scrubString(detail) : DROPPED;
  // A detail the scrubber had to touch was data after all: drop it rather than ship a mask.
  return `${event} ${safe === detail ? safe : DROPPED}`;
}

/** The class name of an error, the only part of an error the app ever logs. */
export function errorClass(err: unknown): string {
  if (err instanceof Error && DETAIL.test(err.name)) return err.name;
  return 'UnknownError';
}

/** A logger for the session ports and screens. In release builds the sink is a no-op. */
export function createLog(sink: LogSink | null): (event: string, detail?: string) => void {
  return (event, detail) => {
    if (sink === null) return;
    const line = formatLog(event, detail);
    if (line !== null) sink(line);
  };
}
