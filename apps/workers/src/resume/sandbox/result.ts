/**
 * The sandbox boundary (docs/design/T-203.md section 4). Shared by the sandboxed handler and the
 * worker that calls it; the worker Zod-validates every result it gets back.
 */
import { z } from 'zod';

export const EXTRACT_LIMITS = {
  /** T-109 resume cap after section 4.1 (Lambda payload limit). */
  maxInputBytes: 4 * 1024 * 1024,
  maxPdfPages: 10,
  /** Normalization drops text past this; store_text rejects longer text as too_long. */
  maxOutputChars: 200_000,
  /** DOCX: same caps as T-109's upload policy for resumes. */
  maxZipEntries: 500,
  maxUnpackedBytes: 50 * 1024 * 1024,
  /** A single XML part larger than this is not a resume. */
  maxXmlPartBytes: 20 * 1024 * 1024,
  wallClockMs: 30_000,
  heapMb: 512,
} as const;

export const EXTRACT_ERROR_CODES = [
  'unsupported_file',
  'extraction_failed',
  'extraction_timeout',
  'encrypted_pdf',
  'scanned_pdf_no_text',
  'xml_entity_rejected',
] as const;
export type ExtractErrorCode = (typeof EXTRACT_ERROR_CODES)[number];

export const FileKind = z.enum(['pdf', 'docx']);
export type FileKind = z.infer<typeof FileKind>;

export const ExtractResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    text: z.string().max(EXTRACT_LIMITS.maxOutputChars),
    pages: z.number().int().min(0).max(EXTRACT_LIMITS.maxPdfPages),
    extractorVersion: z.string().max(80),
  }),
  z.strictObject({ ok: z.literal(false), error: z.enum(EXTRACT_ERROR_CODES) }),
]);
export type ExtractResult = z.infer<typeof ExtractResult>;

/** Raised inside the handler; the code is the only thing that leaves the sandbox. */
export class ExtractError extends Error {
  constructor(readonly code: ExtractErrorCode) {
    super(code);
  }
}
