/** Shared types of the API composition root (T-701), kept apart so its builder files form no cycle. */
import type { KeyManagementService, SharedCopyKeyService, UserKeyring } from '@autopilot/crypto';
import type { DataAccessHandle } from '@autopilot/db';
import type { Fetch } from '@autopilot/inbox';
import type { Gateway } from '@autopilot/llm-gateway';
import type { Logger as ObsLogger } from '@autopilot/observability';
import type { S3Client } from '@aws-sdk/client-s3';
import type { KmsSignClient } from './auth/kms-signer.js';
import type { BootConfig } from './config.js';
import type { Logger } from './deps.js';

/** A wiring problem with a fixed, value-free message, safe to print at boot. */
export class CompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompositionError';
  }
}

/** Network clients a test may replace; production builds them from the config. */
export interface ApiClients {
  readonly kms?: KeyManagementService;
  /** Signs device tokens (T-890); a different port from `kms`, which wraps data keys. */
  readonly tokenKms?: KmsSignClient;
  readonly s3?: { readonly client: S3Client };
  readonly fetch?: Fetch;
  /**
   * The model gateway for visitors without an account (T-866). Production builds none until its
   * transport, guest budget and IAM are set up; then every typed message is read by rules only.
   */
  readonly startGateway?: Pick<Gateway, 'run'>;
}

/** Shared inputs of the builders below. */
export interface Ctx {
  readonly cfg: BootConfig;
  readonly clients: ApiClients;
  readonly data: DataAccessHandle;
  readonly logger: Logger;
  readonly obs: ObsLogger;
  readonly region: { readonly region?: string };
  readonly fetch: Fetch;
  /** Dev/test stand-ins in use, for the boot log line. */
  readonly fallbacks: string[];
}

export interface Keys {
  readonly kms: KeyManagementService;
  readonly keyring: UserKeyring;
  readonly credentialsKeyId: string | undefined;
  /** The import CMK, when configured (or local): opens staged resume text for the 24-hour review view. */
  readonly importKeyId: string | undefined;
  readonly notifyKeyId: string | undefined;
  /** Makes the key of a copy an employer receives (T-969); absent on AWS without its CMK. */
  readonly copyKeys: Pick<SharedCopyKeyService, 'create'> | undefined;
}
