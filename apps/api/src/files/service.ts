import { AppError } from '@autopilot/contracts';
import { isOwnObjectKey, objectKeyFor, uuidv7, type UserKey } from '@autopilot/crypto';
import { createHash } from 'node:crypto';
import type { FileRow, FilesRepo, ObjectStore, PresignedPut } from './ports';
import {
  extensionOf,
  matchDeclared,
  UPLOAD_POLICY,
  UploadRejected,
  type ClientPurpose,
} from './policy';
import type { Scanner } from './scanner';
import { verifyContent } from './sniff';

const UPLOAD_TTL_SECONDS = 300;
const DOWNLOAD_TTL_SECONDS = 300;
/** Shortest presign a caller may ask for (the extension fetches at once; T-408 §18). */
const MIN_DOWNLOAD_TTL_SECONDS = 30;
const PLACEHOLDER_SHA = '0'.repeat(64);
export type ServerPurpose = 'artifact' | 'trace' | 'export';

const MIME_BY_KIND = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
} as const;

export interface FilesServiceDeps {
  repo: FilesRepo;
  store: ObjectStore;
  scanner: Scanner;
}

/** Strip any path and control characters; the name is display-only and never reaches an object key. */
/** Audio is deleted within 24 h (T-602): every audio object carries the tag the lifecycle rule expires. */
export const AUDIO_RETENTION_TAG = { retention: '24h' } as const;
const tagsFor = (purpose: string): { tags?: Readonly<Record<string, string>> } =>
  purpose === 'audio' ? { tags: AUDIO_RETENTION_TAG } : {};

export function safeFilename(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/["\p{Cc}]/gu, '').trim();
  return base.slice(0, 200) || 'file';
}

const fileRef = (userId: string, rowId: string) => ({
  userId,
  table: 'files',
  column: 'object',
  rowId,
});

export function createFilesService({ repo, store, scanner }: FilesServiceDeps) {
  const reject = (err: unknown): never => {
    if (err instanceof UploadRejected) throw new AppError('invalid_request', err.message);
    throw err;
  };

  return Object.freeze({
    /** Step 1: validate what the client declares, record a pending file, hand out a quarantine PUT URL. */
    async requestUpload(
      userId: string,
      input: { purpose: ClientPurpose; filename: string; contentType: string; sizeBytes: number },
    ): Promise<{ fileId: string; upload: PresignedPut; expiresInSeconds: number }> {
      try {
        matchDeclared(input.purpose, input.filename, input.contentType, input.sizeBytes);
      } catch (err) {
        return reject(err);
      }
      const fileId = uuidv7();
      const objectKey = objectKeyFor(userId, input.purpose, fileId);
      await repo.insert({
        id: fileId,
        userId,
        purpose: input.purpose,
        objectKey,
        originalFilename: safeFilename(input.filename),
        mimeSniffed: null,
        sizeBytes: input.sizeBytes,
        sha256: PLACEHOLDER_SHA,
        scanStatus: 'pending',
        scanEngineVersion: null,
        dekEncrypted: false,
      });
      const upload = await store.presignPut('quarantine', objectKey, {
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        ttlSeconds: UPLOAD_TTL_SECONDS,
        ...tagsFor(input.purpose),
      });
      return { fileId, upload, expiresInSeconds: UPLOAD_TTL_SECONDS };
    },

    /** Step 2: sniff, check limits, scan; only a clean file leaves quarantine. Idempotent. */
    async complete(userId: string, fileId: string): Promise<FileRow['scanStatus']> {
      const row = await repo.get(userId, fileId);
      if (!row) throw new AppError('not_found', 'Not found');
      if (row.scanStatus !== 'pending') return row.scanStatus;
      const purpose = row.purpose as ClientPurpose;
      const policy = UPLOAD_POLICY[purpose];
      const bytes = await store.get('quarantine', row.objectKey);
      if (!bytes) throw new AppError('conflict', 'Upload not received yet');
      const discard = async (): Promise<void> => {
        await store.delete('quarantine', row.objectKey);
        await repo.remove(userId, fileId);
      };
      const ext = extensionOf(row.originalFilename ?? '');
      const rule = policy.types.find((t) => t.extensions.includes(ext));
      try {
        if (!rule) throw new UploadRejected('type', 'File type not allowed for this purpose');
        verifyContent(bytes, rule, policy);
      } catch (err) {
        await discard();
        return reject(err);
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const scan = await scanner.scan(bytes); // a scanner error propagates: the file stays pending (fail closed)
      const common = { sha256, sizeBytes: bytes.length, scanEngineVersion: scan.engineVersion };
      if (!scan.clean) {
        // Stays in the quarantine bucket for review; never copied, never served.
        await repo.update(userId, fileId, { ...common, scanStatus: 'quarantined' });
        return 'quarantined';
      }
      await store.put('clean', row.objectKey, bytes, tagsFor(purpose));
      await store.delete('quarantine', row.objectKey);
      await repo.update(userId, fileId, {
        ...common,
        scanStatus: 'clean',
        mimeSniffed: MIME_BY_KIND[rule.kind],
      });
      return 'clean';
    },

    /**
     * Signed download URL after the ownership check (RLS-scoped lookup). Only clean files are
     * served. A caller may ask for a shorter TTL (clamped to 30..300 s), never a longer one.
     */
    async downloadUrl(
      userId: string,
      fileId: string,
      opts: { readonly ttlSeconds?: number } = {},
    ): Promise<{ url: string; expiresInSeconds: number }> {
      const row = await repo.get(userId, fileId);
      if (!row) throw new AppError('not_found', 'Not found');
      if (row.userId !== userId || !isOwnObjectKey(userId, row.objectKey))
        throw new AppError('not_found', 'Not found');
      if (row.dekEncrypted) throw new AppError('not_found', 'Not found'); // ciphertext: use getServerObject
      if (row.scanStatus !== 'clean') throw new AppError('conflict', 'File is not available');
      const ttl = Math.min(
        DOWNLOAD_TTL_SECONDS,
        Math.max(
          MIN_DOWNLOAD_TTL_SECONDS,
          Number.isFinite(opts.ttlSeconds)
            ? Math.floor(opts.ttlSeconds ?? DOWNLOAD_TTL_SECONDS)
            : DOWNLOAD_TTL_SECONDS,
        ),
      );
      const url = await store.presignGet('clean', row.objectKey, {
        filename: safeFilename(row.originalFilename ?? 'file'),
        ttlSeconds: ttl,
      });
      return { url, expiresInSeconds: ttl };
    },

    /** Server-generated objects (traces, exports, snapshots) are encrypted with the user's DEK before upload (S3). */
    async putServerObject(
      userId: string,
      purpose: ServerPurpose,
      plaintext: Uint8Array,
      key: UserKey,
      filename: string,
    ): Promise<string> {
      const fileId = uuidv7();
      const objectKey = objectKeyFor(userId, purpose, fileId);
      const sealed = key.encrypt(fileRef(userId, fileId), plaintext);
      await store.put('clean', objectKey, sealed);
      await repo.insert({
        id: fileId,
        userId,
        purpose,
        objectKey,
        originalFilename: safeFilename(filename),
        mimeSniffed: null,
        sizeBytes: plaintext.length,
        sha256: createHash('sha256').update(plaintext).digest('hex'),
        scanStatus: 'clean',
        scanEngineVersion: 'server-generated',
        dekEncrypted: true,
      });
      return fileId;
    },

    async getServerObject(userId: string, fileId: string, key: UserKey): Promise<Uint8Array> {
      const row = await repo.get(userId, fileId);
      if (!row?.dekEncrypted) throw new AppError('not_found', 'Not found');
      const sealed = await store.get('clean', row.objectKey);
      if (!sealed) throw new AppError('not_found', 'Not found');
      return key.decrypt(fileRef(userId, fileId), sealed);
    },
  });
}
export type FilesService = ReturnType<typeof createFilesService>;
