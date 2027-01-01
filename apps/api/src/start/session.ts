/**
 * Who a visitor without an account is (T-863 D1, D2, D4). The cookie holds a random token. The shared
 * key store holds `guest:<token>`: the guest id and the key that opens their one sealed row. Neither the
 * token nor the key is ever written to Postgres.
 *
 * Every write of a fact replaces both the token and the key. So a cookie that somebody planted in
 * this browser opens nothing that is saved after it, and a store that fails to forget the old token
 * changes nothing: the old key no longer opens the row.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { AppError, StartState, type StartConflict } from '@autopilot/contracts';
import { EMPTY_START_STATE } from '@autopilot/core';
import { GuestKey, newGuestKeyBytes, type Ciphertext } from '@autopilot/crypto';
import {
  deleteGuestStart,
  expireGuestStart,
  insertGuestStart,
  loadGuestStart,
  touchGuestStart,
  updateGuestStart,
  type DataAccessHandle,
  type Tx,
} from '@autopilot/db';
import { GUEST_IDLE_SECONDS, type GuestNotice, type KvStore } from '@autopilot/kv';
import { z } from 'zod';

/** How long a replaced token answers 409 and not "nobody": longer than any request in flight. */
const REPLACED_SECONDS = 60;

const GuestRecord = z.strictObject({
  v: z.literal(1),
  guestId: z.uuid(),
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
const Replaced = z.strictObject({ v: z.literal(1), replaced: z.literal(true) });
const StoredRecord = z.union([GuestRecord, Replaced]);

/** A visitor whose record was found. Only this file makes one. */
export interface Guest {
  readonly id: string;
  readonly token: string;
  readonly key: Uint8Array;
}

export function startConflict(code: StartConflict): AppError {
  const message = code === 'start_busy' ? 'Send that again' : 'Show the current notice first';
  return new AppError('conflict', message, [{ path: '', code }]);
}

const recordName = (token: string): string => `guest:${token}`;
const fieldOf = (id: string) => ({
  userId: id,
  table: 'guest_starts',
  column: 'enc_state',
  rowId: id,
});

const seal = (guest: Guest, state: StartState): Ciphertext =>
  new GuestKey(guest.id, guest.key).encrypt(fieldOf(guest.id), JSON.stringify(state));

/** Null when another key sealed it: this token has been replaced. */
function open(guest: Guest, sealed: Ciphertext): StartState | null {
  try {
    const text = new GuestKey(guest.id, guest.key).decrypt(fieldOf(guest.id), sealed);
    return StartState.parse(JSON.parse(Buffer.from(text).toString('utf8')));
  } catch {
    return null;
  }
}

export interface GuestSessions {
  /** Null when the server issued no such token. Throws `start_busy` for one that was just replaced. */
  find(token: string | null): Promise<Guest | null>;
  /** Moves the visitor's 24 hours. `renew`: the row's clock moved, so the cookie's has to move too. */
  read(guest: Guest): Promise<{ readonly state: StartState; readonly renew: boolean }>;
  /** Applies `change` and seals the result under a new token and key. Null makes a new visitor. */
  write(
    guest: Guest | null,
    noticeVersion: number,
    change: (state: StartState) => StartState,
  ): Promise<{ readonly guest: Guest; readonly state: StartState }>;
  /**
   * Forgets the visitor. When this returns nobody can read what they said, because the key is gone.
   * False: the sealed row is still there, and the sweep takes it.
   */
  drop(guest: Guest): Promise<boolean>;
}

const issue = async (kv: KvStore, id: string): Promise<Guest> => {
  const guest = { id, token: randomBytes(32).toString('base64url'), key: newGuestKeyBytes() };
  const record = { v: 1, guestId: id, key: Buffer.from(guest.key).toString('base64url') };
  await kv.set(recordName(guest.token), JSON.stringify(record), GUEST_IDLE_SECONDS);
  return guest;
};

/** Null when somebody else wrote first, or this key no longer opens the row. */
const store = async (
  tx: Tx,
  from: Guest | null,
  to: Guest,
  noticeVersion: number,
  change: (state: StartState) => StartState,
): Promise<StartState | null> => {
  const row = await loadGuestStart(tx, to.id);
  if (row === null) {
    const state = change(EMPTY_START_STATE);
    const first = { id: to.id, encState: seal(to, state), noticeVersion };
    return (await insertGuestStart(tx, first)) ? state : null;
  }
  const before = from && open(from, row.encState);
  if (!before) return null;
  const state = change(before);
  const next = { encState: seal(to, state), noticeVersion };
  return (await updateGuestStart(tx, to.id, row.version, next)) ? state : null;
};

async function find(kv: KvStore, token: string | null): Promise<Guest | null> {
  if (token === null) return null;
  const raw = await kv.get(recordName(token));
  if (raw === null) return null;
  const record = StoredRecord.safeParse(parseJson(raw));
  if (!record.success) return null;
  if ('replaced' in record.data) throw startConflict('start_busy');
  return {
    id: record.data.guestId,
    token,
    key: new Uint8Array(Buffer.from(record.data.key, 'base64url')),
  };
}

export function createGuestSessions(deps: {
  readonly kv: KvStore;
  readonly data: Pick<DataAccessHandle, 'withGuestTx'>;
  readonly notice: Pick<GuestNotice, 'record' | 'touch' | 'drop'>;
}): GuestSessions {
  const { kv, data, notice } = deps;

  return {
    find: (token) => find(kv, token),

    async read(guest) {
      await kv.touch(recordName(guest.token), GUEST_IDLE_SECONDS);
      await notice.touch(guest.id);
      return data.withGuestTx(guest.id, async (tx) => {
        const row = await loadGuestStart(tx, guest.id);
        if (row === null) return { state: EMPTY_START_STATE, renew: false };
        const state = open(guest, row.encState);
        if (state === null) throw startConflict('start_busy');
        return { state, renew: await touchGuestStart(tx, guest.id) };
      });
    },

    async write(from, noticeVersion, change) {
      const to = await issue(kv, from?.id ?? randomUUID());
      const undo = () => kv.delete(recordName(to.token)).catch(() => undefined);
      let state: StartState | null;
      try {
        await notice.record(to.id, 'message');
        state = await data.withGuestTx(to.id, (tx) => store(tx, from, to, noticeVersion, change));
      } catch (err) {
        await undo();
        throw err;
      }
      if (state === null) {
        await undo();
        throw startConflict('start_busy');
      }
      // The old key opens nothing any more; this only makes the answer to the old cookie a clear one.
      if (from)
        await kv
          .set(
            recordName(from.token),
            JSON.stringify({ v: 1, replaced: true } satisfies z.input<typeof Replaced>),
            REPLACED_SECONDS,
          )
          .catch(() => undefined);
      return { guest: to, state };
    },

    async drop(guest) {
      await kv.delete(recordName(guest.token));
      try {
        await notice.drop(guest.id);
        return await data.withGuestTx(guest.id, async (tx) => {
          const row = await expireGuestStart(tx, guest.id);
          // A file goes first and its row last (D4), so a row with a file is the sweep's until T-868
          // gives this process a way to delete one.
          if (row === null) return true;
          return row.fileId === null && (await deleteGuestStart(tx, guest.id));
        });
      } catch {
        return false;
      }
    },
  };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
