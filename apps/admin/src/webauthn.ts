/**
 * The hardware-key ceremony (docs/design/T-512.md section 5). Registration requires a direct
 * attestation (not `none`), user verification, and an AAGUID on our reviewed allowlist, so synced or
 * platform passkeys are refused. Sign-in requires user verification and checks the signature counter.
 *
 * Attestation is checked against the FIDO Metadata Service. `initFidoMetadata` puts the library's
 * metadata service in strict mode at startup: the library then refuses an AAGUID with no registered
 * metadata statement, checks the attestation certificate chain against that statement's roots, and
 * refuses an authenticator whose status report says it is compromised. Registration also requires a
 * certificate chain (`x5c`), so self attestation, which proves nothing about the model, is refused.
 */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { MetadataService } from '@simplewebauthn/server';
import { decodeAttestationObject, isoBase64URL } from '@simplewebauthn/server/helpers';

type Lib = {
  generateRegistrationOptions: typeof generateRegistrationOptions;
  verifyRegistrationResponse: typeof verifyRegistrationResponse;
  generateAuthenticationOptions: typeof generateAuthenticationOptions;
  verifyAuthenticationResponse: typeof verifyAuthenticationResponse;
};
const REAL: Lib = {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
};

/** The metadata service the library consults. A seam so the startup rule can be tested. */
export interface MetadataServiceLike {
  initialize(opts: { mdsServers: string[]; verificationMode: 'strict' }): Promise<void>;
}

/** The official FIDO Alliance Metadata Service (version 3). */
export const FIDO_MDS_SERVER = 'https://mds3.fidoalliance.org/';

/**
 * Loads the FIDO metadata BLOB (signature checked by the library against the FIDO root) and switches
 * the library to strict mode. Call once at startup; an error here must stop the app, because
 * registration without metadata would accept any attestation chain.
 */
export async function initFidoMetadata(
  mdsServers: readonly string[] = [FIDO_MDS_SERVER],
  service: MetadataServiceLike = MetadataService,
): Promise<void> {
  if (mdsServers.length === 0) throw new Error('at least one FIDO MDS server is required');
  await service.initialize({ mdsServers: [...mdsServers], verificationMode: 'strict' });
}

/** True when the attestation object carries a certificate chain (not self or no attestation). */
export function hasCertificateChain(attestationObject: Uint8Array | undefined): boolean {
  if (attestationObject === undefined) return false;
  try {
    const x5c = decodeAttestationObject(attestationObject as Uint8Array<ArrayBuffer>)
      .get('attStmt')
      .get('x5c');
    return Array.isArray(x5c) && x5c.length > 0;
  } catch {
    return false;
  }
}

export interface WebAuthnConfig {
  readonly rpId: string;
  readonly rpName: string;
  readonly origin: string;
  readonly allowedAaguids: readonly string[];
  /** Test seam. */
  readonly lib?: Lib;
}

export interface StoredKey {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly aaguid: string;
  readonly signCount: number;
  readonly transports: readonly string[];
}

export type RegistrationRefusal =
  | 'not_verified'
  | 'no_attestation'
  | 'no_certificate_chain'
  | 'no_user_verification'
  | 'aaguid_not_allowed';

export interface WebAuthn {
  registrationOptions(
    staff: { staffId: string; email: string },
    existing: readonly StoredKey[],
  ): Promise<{ options: unknown; challenge: string }>;
  verifyRegistration(
    response: unknown,
    challenge: string,
  ): Promise<
    { ok: true; key: Omit<StoredKey, 'signCount'> } | { ok: false; reason: RegistrationRefusal }
  >;
  authenticationOptions(
    keys: readonly StoredKey[],
  ): Promise<{ options: unknown; challenge: string }>;
  verifyAuthentication(
    response: unknown,
    challenge: string,
    keys: readonly StoredKey[],
  ): Promise<{ ok: true; credentialId: string; newCounter: number } | { ok: false }>;
}

const toTransports = (t: readonly string[]) =>
  t as unknown as ('usb' | 'nfc' | 'ble' | 'internal' | 'hybrid')[];

export function createWebAuthn(config: WebAuthnConfig): WebAuthn {
  const lib = config.lib ?? REAL;
  const allowed = new Set(config.allowedAaguids.map((a) => a.toLowerCase()));
  return {
    async registrationOptions(staff, existing) {
      const options = await lib.generateRegistrationOptions({
        rpName: config.rpName,
        rpID: config.rpId,
        userName: staff.email,
        userID: new TextEncoder().encode(staff.staffId),
        attestationType: 'direct',
        authenticatorSelection: {
          authenticatorAttachment: 'cross-platform',
          residentKey: 'discouraged',
          userVerification: 'required',
        },
        excludeCredentials: existing.map((k) => ({
          id: k.credentialId,
          transports: toTransports(k.transports),
        })),
      });
      return { options, challenge: options.challenge };
    },
    async verifyRegistration(response, challenge) {
      let verified;
      try {
        verified = await lib.verifyRegistrationResponse({
          response: response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
          expectedChallenge: challenge,
          expectedOrigin: config.origin,
          expectedRPID: config.rpId,
          requireUserVerification: true,
        });
      } catch {
        return { ok: false, reason: 'not_verified' };
      }
      if (!verified.verified) return { ok: false, reason: 'not_verified' };
      const info = verified.registrationInfo;
      if (info.fmt === 'none') return { ok: false, reason: 'no_attestation' };
      if (!hasCertificateChain(info.attestationObject))
        return { ok: false, reason: 'no_certificate_chain' };
      if (!info.userVerified) return { ok: false, reason: 'no_user_verification' };
      const aaguid = info.aaguid.toLowerCase();
      if (!allowed.has(aaguid)) return { ok: false, reason: 'aaguid_not_allowed' };
      return {
        ok: true,
        key: {
          credentialId: info.credential.id,
          publicKey: isoBase64URL.fromBuffer(info.credential.publicKey),
          aaguid,
          transports: info.credential.transports ?? [],
        },
      };
    },
    async authenticationOptions(keys) {
      const options = await lib.generateAuthenticationOptions({
        rpID: config.rpId,
        userVerification: 'required',
        allowCredentials: keys.map((k) => ({
          id: k.credentialId,
          transports: toTransports(k.transports),
        })),
      });
      return { options, challenge: options.challenge };
    },
    async verifyAuthentication(response, challenge, keys) {
      const id = (response as { id?: unknown }).id;
      const key = keys.find((k) => k.credentialId === id);
      if (key === undefined) return { ok: false };
      try {
        const res = await lib.verifyAuthenticationResponse({
          response: response as Parameters<typeof verifyAuthenticationResponse>[0]['response'],
          expectedChallenge: challenge,
          expectedOrigin: config.origin,
          expectedRPID: config.rpId,
          requireUserVerification: true,
          credential: {
            id: key.credentialId,
            publicKey: isoBase64URL.toBuffer(key.publicKey),
            counter: key.signCount,
            transports: toTransports(key.transports),
          },
        });
        if (!res.verified || !res.authenticationInfo.userVerified) return { ok: false };
        return {
          ok: true,
          credentialId: key.credentialId,
          newCounter: res.authenticationInfo.newCounter,
        };
      } catch {
        return { ok: false };
      }
    },
  };
}
