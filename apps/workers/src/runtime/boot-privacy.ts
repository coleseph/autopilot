/**
 * The privacy role's wiring (T-701 part 1b, ADR-0026): data export, export cleanup, account
 * deletion and every scheduled job (CO-13). Its task role is the only worker role that may unwrap a
 * user DEK, and only with Decrypt.
 */
import { createStripeAdapter } from '@autopilot/billing';
import { UserKeyring } from '@autopilot/crypto';
import { createWrappedKeyStore } from '@autopilot/db';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { OrganizationsClient } from '@aws-sdk/client-organizations';
import { stripeDeletionHook } from '../billing/index.js';
import { createReviewWiring } from '../breakglass/aws.js';
import { createS3AudioStore } from '../practice/index.js';
import {
  createMemoryDeletionLedger,
  createS3DeletionLedger,
  type DeletionLedger,
} from '../privacy/ledger.js';
import { createS3ExportStore } from '../privacy/export-store.js';
import type { ExportStore } from '../privacy/export.js';
import type { ObjectEraser } from '../privacy/deletion.js';
import type { ExternalDeletionHook } from '../privacy/hooks.js';
import { createS3ObjectEraser } from '../privacy/object-eraser.js';
import {
  registerAccountDeletion,
  registerDataExport,
  registerExportDownloadCleanup,
} from '../privacy/workflow.js';
import { kmsFor, localOnly, s3Client, type WorkerCtx } from './boot-context.js';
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

interface Stores {
  readonly exports: ExportStore;
  readonly objects: ObjectEraser;
  readonly ledger: DeletionLedger;
}

function buildStores(ctx: WorkerCtx): Stores {
  const { cfg } = ctx;
  if (!workerGroupEnabled(cfg, 'storage')) {
    localOnly(ctx, 'in-memory export and deletion stores', 'memory-privacy-stores');
    return {
      exports: memoryExportStore(),
      // Nothing was ever uploaded to a bucket in this mode, so there is nothing to erase.
      objects: { deleteByPrefix: () => Promise.resolve(0) },
      ledger: createMemoryDeletionLedger(),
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
    ledger,
  };
}

/**
 * Third parties that must forget the user. Only Stripe has a hook today; WorkOS, the Google grant
 * and site takedown are open (config refuses prod for this role until they exist).
 */
function deletionHooks(ctx: WorkerCtx): ExternalDeletionHook[] {
  const { cfg } = ctx;
  if (cfg.STRIPE_SECRET_KEY === undefined) return [];
  return [
    stripeDeletionHook({
      data: ctx.data,
      stripe: createStripeAdapter({ secretKey: cfg.STRIPE_SECRET_KEY }),
    }),
  ];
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
  return {
    data,
    workflows: {
      dataExport: registerDataExport({ data, keyring, store: stores.exports }),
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
    ...(audio ? { practiceAudio: audio } : {}),
    ...(review ? { breakglassReview: review } : {}),
  };
}
