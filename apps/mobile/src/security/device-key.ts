/**
 * The T-910 DeviceKey port over the native module (T-911 R3). The key is made and used inside the
 * Secure Enclave, StrongBox or the TEE; this file only reshapes what crosses the bridge: the
 * public point becomes a JWK, and the DER signature becomes the 64-byte r || s that ES256 needs.
 * Anything malformed is refused rather than guessed at.
 */
import type { DevicePublicJwk } from '@autopilot/contracts';
import { deviceKeyNative, type DeviceKeyNative, type KeyLevel } from '../../modules/device-key';
import { base64url, fromBase64url } from '../session/encoding';
import type { DeviceKey } from '../session/ports';

export class DeviceKeyError extends Error {
  constructor(what: string) {
    super(`device key: ${what}`);
    this.name = 'DeviceKeyError';
  }
}

const LEVELS: readonly KeyLevel[] = ['secureEnclave', 'strongBox', 'tee', 'software'];

/** 0x04 || X || Y, 65 bytes, to the JWK the pairing route takes. */
export function pointToJwk(point: Uint8Array): DevicePublicJwk {
  if (point.length !== 65 || point[0] !== 0x04) throw new DeviceKeyError('public point');
  return {
    kty: 'EC',
    crv: 'P-256',
    x: base64url(point.slice(1, 33)),
    y: base64url(point.slice(33, 65)),
  };
}

/** One DER INTEGER at `at`, as exactly 32 bytes. */
function derInteger(der: Uint8Array, at: number): { value: Uint8Array; next: number } {
  if (der[at] !== 0x02) throw new DeviceKeyError('signature');
  const len = der[at + 1] ?? 0;
  const start = at + 2;
  const end = start + len;
  if (len < 1 || len > 33 || end > der.length) throw new DeviceKeyError('signature');
  let bytes = der.slice(start, end);
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  // Strict DER: no negative values, and a leading zero only where the next byte needs it.
  if (first >= 0x80) throw new DeviceKeyError('signature');
  if (first === 0x00 && bytes.length > 1) {
    if (second < 0x80) throw new DeviceKeyError('signature');
    bytes = bytes.slice(1);
  }
  if (bytes.length > 32) throw new DeviceKeyError('signature');
  const value = new Uint8Array(32);
  value.set(bytes, 32 - bytes.length);
  return { value, next: end };
}

/** An ASN.1 DER ECDSA-Sig-Value (SEQUENCE of two INTEGERs) to IEEE P1363 r || s. */
export function derToP1363(der: Uint8Array): Uint8Array {
  // A P-256 signature is at most 72 bytes, so the SEQUENCE length always fits one byte.
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new DeviceKeyError('signature');
  const r = derInteger(der, 2);
  const s = derInteger(der, r.next);
  if (s.next !== der.length) throw new DeviceKeyError('signature');
  const out = new Uint8Array(64);
  out.set(r.value, 0);
  out.set(s.value, 32);
  return out;
}

export interface NativeDeviceKey extends DeviceKey {
  /** Where the key made by the last `create` lives; null before any. */
  level(): KeyLevel | null;
}

export function createDeviceKey(native: DeviceKeyNative | null = deviceKeyNative): NativeDeviceKey {
  let level: KeyLevel | null = null;
  const need = (): DeviceKeyNative => {
    if (native === null) throw new DeviceKeyError('unavailable');
    return native;
  };
  return {
    level: () => level,
    async create() {
      const made = await need().create();
      const point = fromBase64url(made.point);
      if (point === null) throw new DeviceKeyError('public point');
      const jwk = pointToJwk(point);
      level = (LEVELS as readonly string[]).includes(made.level) ? (made.level as KeyLevel) : null;
      if (level === null) throw new DeviceKeyError('level');
      return jwk;
    },
    async sign(data) {
      const der = fromBase64url(await need().sign(base64url(data)));
      if (der === null) throw new DeviceKeyError('signature');
      return derToP1363(der);
    },
    async delete() {
      level = null;
      await need().remove();
    },
  };
}
