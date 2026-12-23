export type Bucket = 'quarantine' | 'clean';

export interface FileRow {
  id: string;
  userId: string;
  purpose: string;
  objectKey: string;
  originalFilename: string | null;
  mimeSniffed: string | null;
  sizeBytes: number | null;
  sha256: string;
  scanStatus: 'pending' | 'clean' | 'quarantined';
  scanEngineVersion: string | null;
  dekEncrypted: boolean;
  /** Set once `complete` queued the scan (T-716); the version it pinned. */
  scanRequestedAt?: Date | null;
  scanVersionId?: string | null;
}

/** Every method runs in its own short RLS-scoped transaction (T-102); no I/O happens inside them. */
export interface FilesRepo {
  insert(row: FileRow): Promise<void>;
  get(userId: string, fileId: string): Promise<FileRow | null>;
  /**
   * Owner check inside the route's own user transaction (defineRoute runs `ownership` in one), so
   * it must use `tx` and open no other: user transactions do not nest (T-728 found this).
   */
  ownedInTx(tx: object, userId: string, fileId: string): Promise<boolean>;
  update(
    userId: string,
    fileId: string,
    patch: Partial<Omit<FileRow, 'id' | 'userId'>>,
  ): Promise<void>;
  remove(userId: string, fileId: string): Promise<void>;
  /**
   * Pins the scan to `versionId` and queues the `files.scan` outbox row in one transaction.
   * False when a scan was already requested or the file is no longer pending (idempotent).
   */
  requestScan(userId: string, fileId: string, versionId: string): Promise<boolean>;
}

export interface PresignedPut {
  url: string;
  headers: Record<string, string>;
}

export interface ObjectStore {
  presignPut(
    bucket: Bucket,
    key: string,
    opts: {
      contentType: string;
      sizeBytes: number;
      ttlSeconds: number;
      /** Object tags, signed into the URL as `x-amz-tagging` (the client must send the header). */
      tags?: Readonly<Record<string, string>>;
    },
  ): Promise<PresignedPut>;
  /** Download URL on the separate files hostname, forced to `Content-Disposition: attachment`. */
  presignGet(
    bucket: Bucket,
    key: string,
    opts: { filename: string; ttlSeconds: number },
  ): Promise<string>;
  /**
   * Size and S3 VersionId of the current object, or null when there is none. Reads no bytes
   * (T-716): `complete` pins the scan to this version.
   */
  head(bucket: Bucket, key: string): Promise<{ sizeBytes: number; versionId: string } | null>;
  get(bucket: Bucket, key: string): Promise<Uint8Array | null>;
  put(
    bucket: Bucket,
    key: string,
    bytes: Uint8Array,
    opts?: { tags?: Readonly<Record<string, string>> },
  ): Promise<void>;
  delete(bucket: Bucket, key: string): Promise<void>;
}
