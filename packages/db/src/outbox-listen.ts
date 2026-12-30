/**
 * Outbox wake-up (T-711). A statement trigger on `outbox` sends `NOTIFY outbox_ready` (no payload)
 * when rows are inserted; a worker holding one dedicated connection with `LISTEN outbox_ready`
 * pumps at once instead of waiting for its next poll. Polling stays the fallback: a lost
 * connection, a missed notification or a retry coming due are all picked up by the next poll.
 *
 * The notification carries nothing (no ids, no topic), so a listener learns only that there may be
 * work. The connection reconnects with backoff after an error until `close`.
 */
import type pg from 'pg';

export const OUTBOX_CHANNEL = 'outbox_ready';
/** T-950 §D2: a board became due (new boards, "check now"); no payload, like the outbox's. */
export const CRAWL_CHANNEL = 'crawl_due';

/** The only channels `LISTEN` is ever issued for: the name goes into SQL text, so it is never free text. */
type ListenChannel = typeof OUTBOX_CHANNEL | typeof CRAWL_CHANNEL;
const CHANNELS: ReadonlySet<string> = new Set<ListenChannel>([OUTBOX_CHANNEL, CRAWL_CHANNEL]);

export interface OutboxListener {
  /** Whether a LISTEN connection is open right now (for readiness and tests). */
  readonly listening: boolean;
  close(): Promise<void>;
}

export interface ListenOptions {
  /** Called once per notification batch; must not throw. */
  readonly onReady: () => void;
  /** Called with the SQLSTATE code (never the message) when the connection fails. */
  readonly onError?: (code: string | undefined) => void;
  /** First reconnect delay; doubles up to `maxBackoffMs`. */
  readonly backoffMs?: number;
  readonly maxBackoffMs?: number;
  /** The channel to LISTEN on; the outbox's by default. Only the two named channels (T-950 part 4). */
  readonly channel?: typeof OUTBOX_CHANNEL | typeof CRAWL_CHANNEL;
}

export function listenOutboxOn(pool: pg.Pool, options: ListenOptions): Promise<OutboxListener> {
  const base = options.backoffMs ?? 1000;
  const max = options.maxBackoffMs ?? 30_000;
  const channel = options.channel ?? OUTBOX_CHANNEL;
  // Callers outside the type system (plain JS, a cast) cannot reach the SQL text with another name.
  if (!CHANNELS.has(channel) || !/^[a-z_]{1,63}$/u.test(channel))
    return Promise.reject(new Error(`unknown listen channel ${channel}`));
  let client: pg.PoolClient | null = null;
  let closed = false;
  // Read through a function: `close` can run while `connect` awaits.
  const isClosed = () => closed;
  let delay = base;
  let timer: NodeJS.Timeout | undefined;

  const fail = (err: unknown) => {
    const code = (err as { code?: unknown } | null)?.code;
    options.onError?.(typeof code === 'string' ? code : undefined);
  };

  const dropped = new WeakSet<pg.PoolClient>();
  const drop = (c: pg.PoolClient) => {
    if (dropped.has(c)) return;
    dropped.add(c);
    c.removeAllListeners('notification');
    c.removeAllListeners('error');
    // Destroy rather than return to the pool: the connection is LISTENing or broken.
    c.release(true);
  };

  const connect = async (): Promise<void> => {
    if (isClosed()) return;
    let c: pg.PoolClient | undefined;
    try {
      c = await pool.connect();
      const held = c;
      held.on('notification', (msg) => {
        if (msg.channel === channel) options.onReady();
      });
      held.on('error', (err) => {
        fail(err);
        if (client === held) client = null;
        drop(held);
        schedule();
      });
      await held.query(`LISTEN ${channel}`);
      if (isClosed()) {
        drop(held);
        return;
      }
      client = held;
      delay = base;
      // Rows inserted while no one listened would otherwise wait for the poll.
      options.onReady();
    } catch (err) {
      fail(err);
      if (c !== undefined) drop(c);
      schedule();
    }
  };

  function schedule(): void {
    if (isClosed() || timer !== undefined) return;
    const wait = delay;
    delay = Math.min(delay * 2, max);
    timer = setTimeout(() => {
      timer = undefined;
      void connect();
    }, wait);
    timer.unref();
  }

  return connect().then(() => ({
    get listening() {
      return client !== null;
    },
    async close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      const c = client;
      client = null;
      if (c !== null) {
        await c.query(`UNLISTEN ${channel}`).catch(() => undefined);
        drop(c);
      }
    },
  }));
}
