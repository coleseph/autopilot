import { isoCBOR } from '@simplewebauthn/server/helpers';

/** Test fixtures: CBOR attestation objects with and without a certificate chain. Never used at runtime. */
export function attestationObject(
  attStmt: Record<string, Uint8Array | number | Uint8Array[]>,
): Uint8Array {
  return isoCBOR.encode(
    new Map<string, string | Uint8Array | Map<string, Uint8Array | number | Uint8Array[]>>([
      ['fmt', 'packed'],
      ['attStmt', new Map(Object.entries(attStmt))],
      ['authData', new Uint8Array(37)],
    ]),
  );
}
export const attestationWithChain = (): Uint8Array =>
  attestationObject({ alg: -7, sig: new Uint8Array([1]), x5c: [new Uint8Array([1, 2, 3])] });
export const selfAttestation = (): Uint8Array =>
  attestationObject({ alg: -7, sig: new Uint8Array([1]) });
