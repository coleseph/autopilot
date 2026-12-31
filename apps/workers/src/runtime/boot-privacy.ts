/**
 * The privacy role's wiring (T-701 part 1b, ADR-0026): data export, export cleanup, account
 * deletion and every scheduled job (CO-13). Its task role is the only worker role that may unwrap a
 * user DEK, and only with Decrypt.
 */
import { createS3QuarantineStore } from '../files/quarantine-store.js';
import { createStripeAdapter } from '@autopilot/billing';
import { CredentialCipher, SharedCopyKeyService, UserKeyring } from '@autopilot/crypto';
import { createWrappedKeyStore } from '@autopilot/db';
import { createGoogleOAuth } from '@autopilot/inbox';
import { errorClassOf } from '@autopilot/observability';
import type { SharedObjectWriter } from '@autopilot/sending';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { OrganizationsClient } from '@aws-sdk/client-organizations';
import { stripeDeletionHook } from '../billing/index.js';
import { createReviewWiring } from '../breakglass/aws.js';
import {
  createS3SharedFiles,
  createS3SharedWriter,
  registerInAppDelivery,
  sharedWriter,
} from '../in-app/index.js';
import { createS3AudioStore } from '../practice/index.js';
import {
  createMemoryDeletionLedger,
  createS3DeletionLedger,
  type DeletionLedger,
} from '../privacy/ledger.js';
import { createS3ExportStore } from '../privacy/export-store.js';
import type { ExportStore } from '../privacy/export.js';
import type { ObjectEraser } from '../privacy/deletion.js';
import {
  createWorkOsUsers,
  googleGrantDeletionHook,
  siteUnpublishHook,
  workosDeletionHook,
} from '../privacy/external/hooks.js';
import type { ExternalDeletionHook } from '../privacy/hooks.js';
import {
  createS3GuestFiles,
  createS3ObjectEraser,
  type GuestFiles,
} from '../privacy/object-eraser.js';
import {
  registerAccountDeletion,
  registerDataExport,
  registerExportDownloadCleanup,
} from '../privacy/workflow.js';
import { kmsFor, localOnly, s3Client, type WorkerCtx } from './boot-context.js';
import {
  createDevExportStore,
  createDevObjectEraser,
  createDevSharedWriter,
  devObjects,
} from './dev-objects.js';
import type { WorkerWiring } from './compose.js';
import { workerGroupEnabled } from './config.js';

/** Dev and test only: exports kept in this process. */
function memoryExportStore(): ExportStore {
  const objects = new Map<string, Uint8Array>();
  return {
    get: (key) => Promise.resolve(objects.get(key) ?? null),
    put: (key, body) => {
      objects.set(key, body);
      return Promise.resolve();
    },
    delete: (key) => {
      objects.delete(key);
      return Promise.resolve();
    },
  };
}

/** Dev and test: visitors have no upload there yet (T-868), so there is nothing to erase. */
const noGuestFiles: GuestFiles = {
  erase: () => Promise.resolve(0),
  eraseAll: () => Promise.resolve(0),
};

interface Stores {
  readonly exports: ExportStore;
  readonly objects: ObjectEraser;
  readonly ledger: DeletionLedger;
  readonly guests: GuestFiles;
  readonly shared: SharedObjectWriter;
}

function buildStores(ctx: WorkerCtx): Stores {
  const { cfg } = ctx;
  const dev = workerGroupEnabled(cfg, 'storage') ? undefined : devObjects(ctx);
  if (dev !== undefined) {
    // T-810: the directory the API and the general worker share, so an export this worker builds
    // is the one the API's download route reads, and a deletion erases what the user uploaded.
    localOnly(ctx, 'an in-memory deletion ledger', 'memory-deletion-ledger');
    return {
      exports: createDevExportStore(dev),
      objects: createDevObjectEraser(dev),
      ledger: createMemoryDeletionLedger(),
      guests: noGuestFiles,
      shared: createDevSharedWriter(dev),
    };
  }
  if (!workerGroupEnabled(cfg, 'storage')) {
    localOnly(ctx, 'in-memory export and deletion stores', 'memory-privacy-stores');
    const exports = memoryExportStore();
    return {
      exports,
      // Nothing was ever uploaded to a bucket in this mode, so there is nothing to erase.
      objects: { deleteByPrefix: () => Promise.resolve(0) },
      ledger: createMemoryDeletionLedger(),
      guests: noGuestFiles,
      shared: sharedWriter((key, sealed) => exports.put(key, sealed)),
    };
  }
  const client = s3Client(ctx);
  const buckets = [cfg.S3_DOCUMENTS_BUCKET, cfg.S3_QUARANTINE_BUCKET, cfg.S3_TRACES_BUCKET].filter(
    (b): b is string => b !== undefined,
  );
  let ledger: DeletionLedger;
  if (cfg.DELETION_LEDGER_BUCKET === undefined) {
    localOnly(ctx, 'an in-memory deletion ledger', 'memory-deletion-ledger');
    ledger = createMemoryDeletionLedger();
  } else ledger = createS3DeletionLedger({ client, bucket: cfg.DELETION_LEDGER_BUCKET });
  return {
    exports: createS3ExportStore({ client, bucket: cfg.S3_DOCUMENTS_BUCKET ?? '' }),
    objects: createS3ObjectEraser({ client, buckets }),
    shared: createS3SharedWriter({ client, bucket: cfg.S3_DOCUMENTS_BUCKET ?? '' }),
    ledger,
    // Not the traces bucket: a visitor has no applications, and the role may not list there for them.
    guests: createS3GuestFiles({
      client,
      buckets: [cfg.S3_DOCUMENTS_BUCKET, cfg.S3_QUARANTINE_BUCKET].filter(
        (b): b is string => b !== undefined,
      ),
    }),
  };
}

/**
 * Third parties that must forget the user (T-701 1e, T-210 section 3.2), run in this order before the
 * database delete. Outside dev and test every key is required by config, so each hook is present.
 * site.unpublish is always on: with no publisher (T-605b) it fails closed if a published site exists.
 */
function deletionHooks(ctx: WorkerCtx): ExternalDeletionHook[] {
  const { cfg } = ctx;
  const hooks: ExternalDeletionHook[] = [];
  if (cfg.STRIPE_SECRET_KEY === undefined)
    localOnly(ctx, 'no Stripe deletion hook', 'no-stripe-hook');
  else
    hooks.push(
      stripeDeletionHook({
        data: ctx.data,
        stripe: createStripeAdapter({ secretKey: cfg.STRIPE_SECRET_KEY }),
      }),
    );
  const { kms, keyId } = kmsFor(
    ctx,
    cfg.KMS_CREDENTIALS_KEY_ID,
    'Gmail credentials',
    'credentials',
  );
  // Revoke sends only the token; the client id and secret are unused on this path.
  const google = createGoogleOAuth(ctx.fetch, { clientId: '', clientSecret: '', redirectUri: '' });
  hooks.push(
    googleGrantDeletionHook({
      data: ctx.data,
      opener: new CredentialCipher(kms, keyId),
      oauth: { revoke: (token) => google.revoke(token) },
      log: ctx.log,
    }),
  );
  hooks.push(siteUnpublishHook({ data: ctx.data, publisher: undefined }));
  if (cfg.WORKOS_API_KEY === undefined) localOnly(ctx, 'no WorkOS deletion hook', 'no-workos-hook');
  else
    hooks.push(
      workosDeletionHook({
        data: ctx.data,
        workos: createWorkOsUsers({ apiKey: cfg.WORKOS_API_KEY, fetch: ctx.fetch }),
      }),
    );
  return hooks;
}

function breakglass(ctx: WorkerCtx): WorkerWiring['breakglassReview'] {
  if (!workerGroupEnabled(ctx.cfg, 'breakglass')) {
    localOnly(ctx, 'running without the break-glass review', 'no-breakglass-review');
    ctx.disabled.push('privacy.breakglass_review');
    return undefined;
  }
  const loose = ctx.log as unknown as Record<'info' | 'error', (m: string, f: object) => void>;
  return createReviewWiring({
    env: {
      BREAKGLASS_REVIEW_FUNCTION: ctx.cfg.BREAKGLASS_REVIEW_FUNCTION,
      BREAKGLASS_DB_LOG_GROUP: ctx.cfg.BREAKGLASS_DB_LOG_GROUP,
    },
    lambda: new LambdaClient(ctx.region),
    logs: new CloudWatchLogsClient(ctx.region),
    log: {
      info: (m, f) => {
        loose.info(m, f);
      },
      error: (m, f) => {
        loose.error(m, f);
      },
    },
  });
}

function filesSweep(ctx: WorkerCtx): WorkerWiring['filesSweep'] {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'storage')) {
    ctx.disabled.push('privacy.files_sweep');
    return undefined;
  }
  return {
    store: createS3QuarantineStore({
      client: s3Client(ctx),
      quarantineBucket: cfg.S3_QUARANTINE_BUCKET ?? '',
    }),
  };
}

/** T-969: dev and test keep no old files, and their store cannot list them. */
function sharedFiles(ctx: WorkerCtx): WorkerWiring['sharedFiles'] {
  if (!workerGroupEnabled(ctx.cfg, 'storage')) {
    ctx.disabled.push('privacy.shared_copy_sweep');
    return undefined;
  }
  return createS3SharedFiles({ client: s3Client(ctx), bucket: ctx.cfg.S3_DOCUMENTS_BUCKET ?? '' });
}

function practiceAudio(ctx: WorkerCtx): WorkerWiring['practiceAudio'] {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'storage')) {
    ctx.disabled.push('privacy.audio_sweep', 'privacy.ai_optout_check');
    return undefined;
  }
  return {
    store: createS3AudioStore({
      client: s3Client(ctx),
      quarantineBucket: cfg.S3_QUARANTINE_BUCKET ?? '',
      cleanBucket: cfg.S3_DOCUMENTS_BUCKET ?? '',
    }),
    organizations: new OrganizationsClient(ctx.region),
  };
}

/** T-969: the last check, the copy and the receipt of an automatic application inside the app. */
function inAppDelivery(ctx: WorkerCtx, keyring: UserKeyring, store: SharedObjectWriter) {
  const { kms, keyId } = kmsFor(ctx, ctx.cfg.KMS_SHARED_COPIES_KEY_ID, 'shared copies', 'shared');
  return registerInAppDelivery({
    data: ctx.data,
    keys: keyring,
    copyKeys: new SharedCopyKeyService(kms, keyId),
    store,
    onGaveUp: (applicationId, err) => {
      ctx.log.error('in-app delivery gave up', {
        event: 'in_app.delivery.gave_up',
        applicationId,
        errorClass: errorClassOf(err),
      });
    },
  });
}

export function buildPrivacy(ctx: WorkerCtx): WorkerWiring {
  const { data } = ctx;
  const { kms, keyId } = kmsFor(ctx, ctx.cfg.KMS_DATA_KEY_ID, 'user data keys', 'data');
  const keyring = new UserKeyring({
    kms,
    wrappingKeyId: keyId,
    store: createWrappedKeyStore(data),
  });
  const stores = buildStores(ctx);
  const review = breakglass(ctx);
  const audio = practiceAudio(ctx);
  const sweep = filesSweep(ctx);
  const shared = sharedFiles(ctx);
  return {
    data,
    workflows: {
      dataExport: registerDataExport({ data, keyring, store: stores.exports }),
      inAppDelivery: inAppDelivery(ctx, keyring, stores.shared),
      exportDownloadCleanup: registerExportDownloadCleanup({ store: stores.exports }),
      accountDeletion: registerAccountDeletion({
        data,
        keyring,
        objects: stores.objects,
        hooks: deletionHooks(ctx),
        ledger: stores.ledger,
      }),
    },
    retentionPurge: true,
    guestFiles: stores.guests,
    ...(audio ? { practiceAudio: audio } : {}),
    ...(sweep ? { filesSweep: sweep } : {}),
    ...(shared ? { sharedFiles: shared } : {}),
    ...(review ? { breakglassReview: review } : {}),
  };
}
