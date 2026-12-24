import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile } from '../route';

/** Purposes a client may upload. Server-generated purposes (artifact, trace, export) never take client bytes. */
export const UploadPurpose = z.enum(['resume', 'writing_sample', 'audio']);
export type UploadPurpose = z.infer<typeof UploadPurpose>;

export const ScanStatus = z.enum(['pending', 'clean', 'quarantined']);

export const filesCreateUpload = defineContract({
  id: 'files.createUpload',
  method: 'POST',
  path: '/v1/files/uploads',
  body: strict({
    purpose: UploadPurpose,
    filename: z.string().min(1).max(200),
    contentType: z.string().min(1).max(100),
    sizeBytes: z.number().int().positive(),
  }),
  response: z.object({
    fileId: Id,
    uploadUrl: z.url(),
    /** Headers the client must send with the PUT. */
    uploadHeaders: z.record(z.string(), z.string()),
    expiresInSeconds: z.number().int(),
  }),
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
  rateLimit: 'upload',
  // The service records the row in its own transaction, then presigns (T-728 found the nesting).
  externalIo: true,
});

export const filesComplete = defineContract({
  id: 'files.complete',
  method: 'POST',
  path: '/v1/files/:id/complete',
  params: strict({ id: Id }),
  response: z.object({ fileId: Id, status: ScanStatus }),
  auth: withMobile({ kind: 'owner', audiences: ['web'], resource: 'file', idParam: 'id' }),
  rateLimit: 'upload',
  externalIo: true,
});

/** The status a client polls while the worker scans an upload (T-716). */
export const filesGet = defineContract({
  id: 'files.get',
  method: 'GET',
  path: '/v1/files/:id',
  params: strict({ id: Id }),
  response: z.object({
    fileId: Id,
    status: ScanStatus,
    purpose: z.string().max(40),
    sizeBytes: z.number().int().nonnegative().nullable(),
  }),
  auth: withMobile({ kind: 'owner', audiences: ['web'], resource: 'file', idParam: 'id' }),
  // The service reads the row in its own transaction.
  externalIo: true,
});

export const filesDownload = defineContract({
  id: 'files.download',
  method: 'GET',
  path: '/v1/files/:id/download-url',
  params: strict({ id: Id }),
  response: z.object({ url: z.url(), expiresInSeconds: z.number().int() }),
  auth: { kind: 'owner', audiences: ['web'], resource: 'file', idParam: 'id' },
  externalIo: true,
});
