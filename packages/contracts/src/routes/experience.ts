import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract } from '../route';

/**
 * Experience bank contracts (docs/design/T-203.md section 3.2). The import routes start and report
 * a resume import; nothing here carries resume text, so responses hold ids, codes and counts only.
 */

/** Mirrors packages/db RESUME_IMPORT_STATUSES; a db unit test keeps the two equal. */
export const ResumeImportStatus = z.enum([
  'queued',
  'extracting',
  'parsing',
  'merging',
  'review',
  'done',
  'failed',
]);
export type ResumeImportStatus = z.infer<typeof ResumeImportStatus>;

/** Closed error enum (section 3.3); mirrors packages/db RESUME_IMPORT_ERRORS. */
export const ResumeImportError = z.enum([
  'file_not_ready',
  'unsupported_file',
  'extraction_failed',
  'extraction_timeout',
  'encrypted_pdf',
  'scanned_pdf_no_text',
  'xml_entity_rejected',
  'empty_text',
  'too_long',
  'parse_failed',
  'parse_unusable',
  'budget_exceeded',
]);
export type ResumeImportError = z.infer<typeof ResumeImportError>;

export const ResumeNameCheck = z.enum(['match', 'mismatch', 'not_found']);

/** Counts only (section 2.1); `duplicate_of` is the earlier import's id when the text was already imported. */
export const ResumeImportStats = z.object({
  roles: z.number().int().optional(),
  facts: z.number().int().optional(),
  facts_dropped: z.number().int().optional(),
  facts_rewritten: z.number().int().optional(),
  merged: z.number().int().optional(),
  new: z.number().int().optional(),
  duplicate_of: Id.optional(),
});

export const ResumeImport = z.object({
  id: Id,
  fileId: Id.nullable(),
  status: ResumeImportStatus,
  errorCode: ResumeImportError.nullable(),
  nameCheck: ResumeNameCheck.nullable(),
  stats: ResumeImportStats.nullable(),
  createdAt: z.iso.datetime(),
});
export type ResumeImport = z.infer<typeof ResumeImport>;

export const experienceImportsCreate = defineContract({
  id: 'experience.importsCreate',
  method: 'POST',
  path: '/v1/experience/imports',
  body: strict({ fileId: Id }),
  response: ResumeImport,
  auth: { kind: 'authenticated', audiences: ['web'] },
  // Each new import ends in one model call; the per-user LLM bucket bounds it.
  rateLimit: 'llm',
});

export const experienceImportsGet = defineContract({
  id: 'experience.importsGet',
  method: 'GET',
  path: '/v1/experience/imports/:importId',
  params: strict({ importId: Id }),
  response: ResumeImport,
  auth: { kind: 'owner', audiences: ['web'], resource: 'resume_import', idParam: 'importId' },
});
