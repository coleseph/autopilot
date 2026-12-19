/**
 * Deletion ledger (T-210 design 3.5, docs/runbooks/restore.md). One write-once entry per completed
 * account deletion, kept outside the database in an Object Lock bucket for longer than any backup
 * (infra Storage/DeletionLedger). A database restore cannot undo a deletion, because the
 * post-restore re-apply reads this ledger, not only the (restored, therefore stale) database.
 *
 * Entries hold ids and a time only (S1): no email, no name, nothing the user typed.
 */
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { z } from 'zod';

export const DeletionLedgerEntry = z.strictObject({
  userId: z.uuid(),
  requestId: z.uuid(),
  completedAt: z.iso.datetime(),
});
export type DeletionLedgerEntry = z.infer<typeof DeletionLedgerEntry>;

/** Write side (workers: put only). Recording the same entry twice is harmless. */
export interface DeletionLedger {
  record(entry: DeletionLedgerEntry): Promise<void>;
}

/** Read side (the restore operator: list and get only). */
export interface DeletionLedgerReader {
  list(): Promise<DeletionLedgerEntry[]>;
}

export const LEDGER_PREFIX = 'deletion-ledger/';
export const ledgerKey = (userId: string): string =>
  `${LEDGER_PREFIX}${z.uuid().parse(userId)}.json`;

/** For tests and local runs. */
export function createMemoryDeletionLedger(): DeletionLedger &
  DeletionLedgerReader & { readonly entries: Map<string, DeletionLedgerEntry> } {
  const entries = new Map<string, DeletionLedgerEntry>();
  return {
    entries,
    record(entry) {
      const e = DeletionLedgerEntry.parse(entry);
      entries.set(ledgerKey(e.userId), e);
      return Promise.resolve();
    },
    list() {
      return Promise.resolve([...entries.values()]);
    },
  };
}

export interface S3DeletionLedgerOptions {
  readonly client: Pick<S3Client, 'send'>;
  readonly bucket: string;
}

/**
 * S3 adapter. The bucket's default Object Lock retention applies to every put; the SHA-256
 * checksum satisfies Object Lock's integrity-header requirement.
 */
export function createS3DeletionLedger({
  client,
  bucket,
}: S3DeletionLedgerOptions): DeletionLedger & DeletionLedgerReader {
  return {
    async record(entry) {
      const e = DeletionLedgerEntry.parse(entry);
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: ledgerKey(e.userId),
          Body: JSON.stringify(e),
          ContentType: 'application/json',
          ServerSideEncryption: 'aws:kms',
          ChecksumAlgorithm: 'SHA256',
        }),
      );
    },
    async list() {
      const out: DeletionLedgerEntry[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: LEDGER_PREFIX,
            ContinuationToken: token,
          }),
        );
        for (const obj of page.Contents ?? []) {
          if (obj.Key === undefined) continue;
          const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: obj.Key }));
          const text = (await res.Body?.transformToString('utf-8')) ?? '';
          // A malformed entry fails the run: the operator must look, not silently skip a deletion.
          out.push(DeletionLedgerEntry.parse(JSON.parse(text)));
        }
        token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
      return out;
    },
  };
}
