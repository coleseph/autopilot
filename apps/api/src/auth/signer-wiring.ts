/**
 * Which key signs device tokens (T-890). Apart from the composition root, as kv-wiring.ts is, and
 * without importing it (no cycle).
 */
import { KMSClient } from '@aws-sdk/client-kms';
import { CompositionError, type Ctx } from '../compose-context.js';
import { isLocal } from '../config.js';
import { LocalEs256Signer } from './jwt.js';
import { deferredKmsSigner, type KmsSigner } from './kms-signer.js';

/** T-890: the KMS key where one is configured, always in prod; else the PEM, or dev's ephemeral key. */
export function buildSigner(ctx: Ctx): KmsSigner & { readonly ready: Promise<void> } {
  const { cfg } = ctx;
  const keyId = cfg.AUTH_SIGNING_KMS_KEY_ID;
  if (keyId !== undefined) {
    const made = deferredKmsSigner({
      // The SDK's own retries stay inside kms-signer.ts's deadline for one call.
      client: ctx.clients.tokenKms ?? new KMSClient({ ...ctx.region, maxAttempts: 2 }),
      keyId,
      publishedKeyIds: cfg.AUTH_SIGNING_KMS_PUBLISHED_KEY_IDS ?? [],
      onFailure: (errorName) => {
        ctx.logger.error({ event: 'auth.token_signing_failed', errorName }, 'KMS did not sign');
      },
    });
    const ready = made.ready.catch(() => {
      throw new CompositionError('the token signing key could not be used');
    });
    ready.catch(() => undefined);
    return { ...made, ready };
  }
  if (cfg.ENV === 'prod')
    throw new CompositionError('prod signs tokens with a KMS key only (AUTH_SIGNING_KMS_KEY_ID)');
  if (cfg.AUTH_SIGNING_KEY_PEM === undefined) {
    if (!isLocal(cfg.ENV))
      throw new CompositionError('an ephemeral token signing key is for dev and test only');
    ctx.fallbacks.push('ephemeral-signing-key');
  }
  const signer = new LocalEs256Signer(cfg.AUTH_SIGNING_KID, cfg.AUTH_SIGNING_KEY_PEM);
  return {
    signer,
    keys: { publicKeys: new Map([[signer.kid, signer.publicKey]]) },
    ready: Promise.resolve(),
  };
}
