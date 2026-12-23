import type { Bucket, FileRow, FilesRepo, ObjectStore } from '../src/files/ports';

export class MemoryFilesRepo implements FilesRepo {
  rows = new Map<string, FileRow>();
  insert(row: FileRow) {
    this.rows.set(row.id, { ...row });
    return Promise.resolve();
  }
  ownedInTx(_tx: object, userId: string, fileId: string) {
    return Promise.resolve(this.rows.get(fileId)?.userId === userId);
  }
  get(userId: string, fileId: string) {
    const r = this.rows.get(fileId);
    return Promise.resolve(r?.userId === userId ? { ...r } : null); // RLS: other users see nothing
  }
  update(userId: string, fileId: string, patch: Partial<FileRow>) {
    const r = this.rows.get(fileId);
    if (r?.userId === userId) Object.assign(r, patch);
    return Promise.resolve();
  }
  /** What the real repo writes to the outbox in the same transaction. */
  scanQueue: { fileId: string; userId: string }[] = [];
  requestScan(userId: string, fileId: string, versionId: string) {
    const r = this.rows.get(fileId);
    if (r?.userId !== userId || r.scanStatus !== 'pending' || r.scanRequestedAt != null)
      return Promise.resolve(false);
    Object.assign(r, { scanRequestedAt: new Date(), scanVersionId: versionId });
    this.scanQueue.push({ fileId, userId });
    return Promise.resolve(true);
  }
  remove(userId: string, fileId: string) {
    if (this.rows.get(fileId)?.userId === userId) this.rows.delete(fileId);
    return Promise.resolve();
  }
}

/** In-memory object store with the same contract as the S3 adapter (fake signed URLs on the files hostname). */
export class MemoryObjectStore implements ObjectStore {
  objects = new Map<string, Uint8Array>();
  /** Tags set when each object was written (`bucket:key`), and tags signed into issued upload URLs. */
  tags = new Map<string, Readonly<Record<string, string>>>();
  signedTags = new Map<string, Readonly<Record<string, string>>>();
  private k = (b: Bucket, key: string) => `${b}:${key}`;
  presignPut(
    bucket: Bucket,
    key: string,
    o: {
      contentType: string;
      sizeBytes: number;
      ttlSeconds: number;
      tags?: Readonly<Record<string, string>>;
    },
  ) {
    if (o.tags) this.signedTags.set(this.k(bucket, key), o.tags);
    return Promise.resolve({
      url: `https://uploads.files.test/${bucket}/${key}?X-Expires=${o.ttlSeconds}`,
      headers: { 'content-type': o.contentType, 'content-length': String(o.sizeBytes) },
    });
  }
  presignGet(bucket: Bucket, key: string, o: { filename: string; ttlSeconds: number }) {
    return Promise.resolve(
      `https://files.test/${bucket}/${key}?X-Expires=${o.ttlSeconds}&response-content-disposition=attachment`,
    );
  }
  /** Bumped on every put, so a second PUT to the same key is a new version. */
  versions = new Map<string, number>();
  /** How many times `get` read the object; T-716 requires `complete` to read none. */
  gets = 0;
  head(bucket: Bucket, key: string) {
    const bytes = this.objects.get(this.k(bucket, key));
    return Promise.resolve(
      bytes === undefined
        ? null
        : {
            sizeBytes: bytes.length,
            versionId: `v${String(this.versions.get(this.k(bucket, key)) ?? 1)}`,
          },
    );
  }
  get(bucket: Bucket, key: string) {
    this.gets += 1;
    return Promise.resolve(this.objects.get(this.k(bucket, key)) ?? null);
  }
  put(
    bucket: Bucket,
    key: string,
    bytes: Uint8Array,
    opts?: { tags?: Readonly<Record<string, string>> },
  ) {
    this.objects.set(this.k(bucket, key), bytes);
    this.versions.set(this.k(bucket, key), (this.versions.get(this.k(bucket, key)) ?? 0) + 1);
    if (opts?.tags) this.tags.set(this.k(bucket, key), opts.tags);
    return Promise.resolve();
  }
  delete(bucket: Bucket, key: string) {
    this.objects.delete(this.k(bucket, key));
    return Promise.resolve();
  }
  has(bucket: Bucket, key: string) {
    return this.objects.has(this.k(bucket, key));
  }
}

export const pdf = () => new Uint8Array(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'));
