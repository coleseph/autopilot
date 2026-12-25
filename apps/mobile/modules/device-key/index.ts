/**
 * The native face of the device key (T-911 R3), as the module exposes it. Nothing here holds key
 * material: `create` returns the public point, `sign` returns a DER signature over bytes the caller
 * chose, and both travel as base64url. src/security/device-key.ts is the only importer (lint).
 */
import { requireOptionalNativeModule } from 'expo';

/** Where the private key lives. The app sends it at pairing as `keyLevel` (T-901). */
export type KeyLevel = 'secureEnclave' | 'strongBox' | 'tee' | 'software';

export interface DeviceKeyNative {
  /** Replaces any key with a new one; `point` is the uncompressed public point, 0x04 || X || Y. */
  create(): Promise<{ point: string; level: string }>;
  /** ECDSA P-256 with SHA-256 over the decoded bytes; the signature is ASN.1 DER. */
  sign(data: string): Promise<string>;
  remove(): Promise<void>;
}

/** Null where the native module is not built in (Expo Go, jest). */
export const deviceKeyNative = requireOptionalNativeModule<DeviceKeyNative>('DeviceKey');
