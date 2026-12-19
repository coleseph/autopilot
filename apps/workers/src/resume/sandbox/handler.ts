/**
 * The sandboxed extractor (docs/design/T-203.md section 4.2): bytes in, text or an error code
 * out. Identical in the Lambda and the local child process. It imports no @autopilot package, no
 * database or AWS client (dependency-cruiser rule `resume-sandbox-isolated`).
 */
import { extractDocx } from './docx.js';
import { extractPdf } from './pdf.js';
import { EXTRACT_LIMITS, ExtractError, type ExtractResult, type FileKind } from './result.js';

export const EXTRACTOR_VERSION = 'pdfjs-6.5.438/mammoth-1.13.1/sandbox-1';

export async function extract(bytes: Buffer, kind: FileKind): Promise<ExtractResult> {
  try {
    if (bytes.length === 0 || bytes.length > EXTRACT_LIMITS.maxInputBytes) {
      throw new ExtractError('unsupported_file');
    }
    const { text, pages } =
      kind === 'pdf' ? await extractPdf(bytes) : { text: await extractDocx(bytes), pages: 0 };
    return {
      ok: true,
      text: text.slice(0, EXTRACT_LIMITS.maxOutputChars),
      pages,
      extractorVersion: EXTRACTOR_VERSION,
    };
  } catch (err) {
    return { ok: false, error: err instanceof ExtractError ? err.code : 'extraction_failed' };
  }
}
