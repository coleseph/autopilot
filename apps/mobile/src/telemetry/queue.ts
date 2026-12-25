/**
 * The phone's in-memory event queue (T-936 D6). It never touches storage: only the one pending
 * crash does (security/telemetry-pending.ts).
 * - at most 50 events wait; more are dropped;
 * - `app.start` and `screen.slow` are kept 1 in 10 and carry `sample: 10`;
 * - `app.crash` and `call.failed` are not sampled, but each is capped at 10 per app session;
 * - a flush sends bodies of at most 20 events and 16 KB, and a refused or failed body is dropped:
 *   health events are never retried.
 * Every event is parsed with the contract before it is queued, so nothing outside the allow-list
 * can be sent (AC 1).
 */
import {
  CLIENT_EVENTS_MAX_BATCH,
  CLIENT_EVENTS_MAX_BYTES,
  ClientEvent,
  type ClientEvent as Event,
} from '@autopilot/contracts';
import type { DeviceFields } from './device';

export const QUEUE_MAX = 50;
export const CAP_PER_SESSION = 10;
export const SAMPLE_RATE = 10;

type Common = keyof DeviceFields | 'at';
type Omit2<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** An event before the queue adds the device fields, the session time and the sample rate. */
export type EventDraft = Omit2<Event, Common | 'sample'>;

const SAMPLED: ReadonlySet<Event['name']> = new Set(['app.start', 'screen.slow']);
const CAPPED: ReadonlySet<Event['name']> = new Set(['app.crash', 'call.failed']);

export interface QueueDeps {
  readonly device: () => DeviceFields;
  /** Milliseconds since this app session started. */
  readonly sessionMs: () => number;
  /** A number in [0, 1). Sampling only: no id or secret comes from it. */
  readonly random: () => number;
}

export type Send = (events: readonly Event[]) => Promise<boolean>;

export class EventQueue {
  private events: Event[] = [];
  private readonly sent = new Map<Event['name'], number>();

  constructor(private readonly deps: QueueDeps) {}

  /** The full event for a draft, checked against the contract, or null when it does not pass. */
  complete(draft: EventDraft): Event | null {
    const parsed = ClientEvent.safeParse({
      ...draft,
      ...this.deps.device(),
      at: Math.max(0, Math.round(this.deps.sessionMs())),
      ...(SAMPLED.has(draft.name) ? { sample: SAMPLE_RATE } : {}),
    });
    return parsed.success ? parsed.data : null;
  }

  /** Queues one event, sampled. Returns whether it was kept. */
  add(draft: EventDraft): boolean {
    if (SAMPLED.has(draft.name) && this.deps.random() >= 1 / SAMPLE_RATE) return false;
    const event = this.complete(draft);
    return event !== null && this.keep(event);
  }

  /** Queues an event that is already whole (the pending crash from the last session). */
  keep(event: Event): boolean {
    const seen = this.sent.get(event.name) ?? 0;
    if (CAPPED.has(event.name) && seen >= CAP_PER_SESSION) return false;
    if (this.events.length >= QUEUE_MAX) return false;
    const parsed = ClientEvent.safeParse(event);
    if (!parsed.success) return false;
    this.sent.set(event.name, seen + 1);
    this.events.push(parsed.data);
    return true;
  }

  get size(): number {
    return this.events.length;
  }

  /** Sends everything queued, in bodies the route accepts. Anything not accepted is dropped. */
  async flush(send: Send): Promise<void> {
    const all = this.events;
    this.events = [];
    for (const body of batches(all)) {
      try {
        await send(body);
      } catch {
        // Dropped: health events are never retried (D6).
      }
    }
  }
}

/** Splits events into bodies of at most 20 events and 16 KB, in order. */
export function batches(events: readonly Event[]): Event[][] {
  const out: Event[][] = [];
  let current: Event[] = [];
  const bytes = (list: readonly Event[]) => JSON.stringify({ events: list }).length;
  for (const ev of events) {
    const next = [...current, ev];
    if (next.length > CLIENT_EVENTS_MAX_BATCH || bytes(next) > CLIENT_EVENTS_MAX_BYTES) {
      if (current.length > 0) out.push(current);
      current = bytes([ev]) > CLIENT_EVENTS_MAX_BYTES ? [] : [ev];
    } else current = next;
  }
  if (current.length > 0) out.push(current);
  return out;
}
