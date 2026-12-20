/**
 * What the extension remembers about pairing across browser restarts (T-726 §3, D-24).
 *
 * Tokens stay in `storage.session` only (S2); this module holds the small non-secret facts in
 * `storage.local` that let the panel say why it is unpaired: a random install id, whether this
 * browser was ever paired, why it last became unpaired, and the label the user gave it. None of
 * these grants anything: a stolen profile yields no token, code or verifier.
 */
import { z } from 'zod';
import type { StorageArea } from './chrome.js';
import type { CryptoLike } from './pkce.js';

export const INSTALLATION_KEY = 'installationId';
export const PAIRED_BEFORE_KEY = 'pairedBefore';
export const UNPAIR_REASON_KEY = 'lastUnpairReason';
export const DEVICE_LABEL_KEY = 'deviceLabel';
/** Every key this module writes; the storage test pins that nothing else about pairing lands in `local`. */
export const PAIRING_LOCAL_KEYS = [
  INSTALLATION_KEY,
  PAIRED_BEFORE_KEY,
  UNPAIR_REASON_KEY,
  DEVICE_LABEL_KEY,
] as const;

export type UnpairReason = 'disconnected' | 'revoked';
const Reason = z.enum(['disconnected', 'revoked']);
const InstallId = z.uuid();
const Label = z.string().trim().min(1).max(80);

export type PairingState = 'never_paired' | 'session_ended' | 'revoked' | 'paired';

/** Pure: the panel state table of T-726 §3.2. */
export function pairingStateOf(
  paired: boolean,
  pairedBefore: boolean,
  reason: UnpairReason | null,
): PairingState {
  if (paired) return 'paired';
  if (!pairedBefore) return 'never_paired';
  if (reason === 'revoked') return 'revoked';
  if (reason === 'disconnected') return 'never_paired';
  return 'session_ended';
}

/** A random UUID v4 from the injected crypto (the service worker's `crypto.randomUUID` is not in CryptoLike). */
export function uuidV4(crypto: CryptoLike): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface PairingMeta {
  /** The install id, created on first use and then kept for the life of the install. */
  installationId(): Promise<string>;
  /** A pairing completed: remember it and clear any unpair reason. */
  markPaired(deviceLabel?: string): Promise<void>;
  /** The tokens are gone for a reason the user should be told about. */
  markUnpaired(reason: UnpairReason): Promise<void>;
  state(paired: boolean): Promise<{ state: PairingState; deviceLabel: string | null }>;
  /** Label to offer on the next pairing; never trusted by the server. */
  deviceLabel(): Promise<string | null>;
}

export function createPairingMeta(local: StorageArea, crypto: CryptoLike): PairingMeta {
  const read = async () => {
    const got = await local.get(PAIRING_LOCAL_KEYS);
    const reason = Reason.safeParse(got[UNPAIR_REASON_KEY]);
    const label = Label.safeParse(got[DEVICE_LABEL_KEY]);
    return {
      installationId: InstallId.safeParse(got[INSTALLATION_KEY]),
      pairedBefore: got[PAIRED_BEFORE_KEY] === true,
      reason: reason.success ? reason.data : null,
      label: label.success ? label.data : null,
    };
  };
  let creating: Promise<string> | null = null;
  return {
    async installationId() {
      const got = await read();
      if (got.installationId.success) return got.installationId.data;
      // One id even when two callers race on a fresh install.
      creating ??= (async () => {
        const id = uuidV4(crypto);
        await local.set({ [INSTALLATION_KEY]: id });
        return id;
      })().finally(() => {
        creating = null;
      });
      return creating;
    },
    async markPaired(deviceLabel) {
      const label = Label.safeParse(deviceLabel);
      await local.set({
        [PAIRED_BEFORE_KEY]: true,
        [UNPAIR_REASON_KEY]: null,
        ...(label.success ? { [DEVICE_LABEL_KEY]: label.data } : {}),
      });
    },
    async markUnpaired(reason) {
      await local.set({ [PAIRED_BEFORE_KEY]: true, [UNPAIR_REASON_KEY]: reason });
    },
    async state(paired) {
      const got = await read();
      return {
        state: pairingStateOf(paired, got.pairedBefore, got.reason),
        deviceLabel: got.label,
      };
    },
    async deviceLabel() {
      return (await read()).label;
    },
  };
}
