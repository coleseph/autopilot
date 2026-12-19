/**
 * PDF text extraction (docs/design/T-203.md section 4.3) with pdf.js in-process ("fake worker"):
 * no fonts, images, XFA, streaming or fetches; at most 10 pages. Encrypted PDFs and image-only
 * PDFs fail with their own codes (no OCR in v1).
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { EXTRACT_LIMITS, ExtractError } from './result.js';

// pdf.js looks for an already-loaded worker here before trying to import one from disk or a URL.
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

interface Item {
  str: string;
  x: number;
  y: number;
  hasEOL: boolean;
}

function toItem(raw: unknown): Item | null {
  if (typeof raw !== 'object' || raw === null || !('str' in raw)) return null;
  const r = raw as { str: string; transform?: number[]; hasEOL?: boolean };
  return {
    str: r.str,
    x: r.transform?.[4] ?? 0,
    y: r.transform?.[5] ?? 0,
    hasEOL: r.hasEOL === true,
  };
}

/** Rebuilds lines by y (top to bottom), then x; items within 2pt of a line's y join that line. */
export function linesFromItems(items: readonly Item[]): string {
  const rows: { y: number; parts: Item[] }[] = [];
  for (const it of items) {
    if (it.str.trim() === '') continue;
    const row = rows.find((r) => Math.abs(r.y - it.y) <= 2);
    if (row) row.parts.push(it);
    else rows.push({ y: it.y, parts: [it] });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((r) =>
      r.parts
        .sort((a, b) => a.x - b.x)
        .map((p) => p.str)
        .join(' '),
    )
    .join('\n');
}

function isPasswordError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: string }).name === 'PasswordException'
  );
}

export async function extractPdf(buf: Buffer): Promise<{ text: string; pages: number }> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    enableXfa: false,
    disableStream: true,
    disableAutoFetch: true,
    stopAtErrors: false,
    maxImageSize: 0,
    verbosity: 0,
  });
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    throw new ExtractError(isPasswordError(err) ? 'encrypted_pdf' : 'extraction_failed');
  }
  try {
    const pages = Math.min(doc.numPages, EXTRACT_LIMITS.maxPdfPages);
    const out: string[] = [];
    for (let n = 1; n <= pages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      out.push(linesFromItems(content.items.map(toItem).filter((i): i is Item => i !== null)));
      page.cleanup();
    }
    const text = out.join('\n\n');
    if (pages > 0 && text.replace(/\s/gu, '').length < 200)
      throw new ExtractError('scanned_pdf_no_text');
    return { text, pages };
  } catch (err) {
    if (err instanceof ExtractError) throw err;
    throw new ExtractError('extraction_failed');
  } finally {
    await task.destroy();
  }
}
