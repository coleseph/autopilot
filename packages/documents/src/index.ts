/**
 * Resume renderer (T-402): a validated TailoredResume becomes a text-based PDF and a DOCX, each
 * with a content hash. Rendering never calls a model and adds no content of its own.
 */
import { createHash } from 'node:crypto';
import type { TailoredResume } from '@autopilot/core';
import { renderDocx } from './docx.js';
import { layoutResume, sourceText, type ResumeHeader } from './layout.js';
import { DEFAULT_RENDER_LIMITS, RenderRefusedError, type RenderLimits } from './limits.js';
import { renderPdf } from './pdf.js';

export {
  DEFAULT_RENDER_LIMITS,
  RenderRefusedError,
  type RenderLimits,
  type RenderRefusal,
} from './limits.js';

export type { ResumeHeader } from './layout.js';
export { layoutResume, sourceText } from './layout.js';

export interface RenderedArtifact {
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly mime: string;
}
export interface RenderedResume {
  readonly pdf: RenderedArtifact;
  readonly docx: RenderedArtifact;
  /** Text both files must carry (round-trip reference). */
  readonly text: string;
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/**
 * Bounded (see limits.ts): refuses with a RenderRefusedError instead of producing an oversized or
 * runaway document. No network, file system or clock access beyond the elapsed-time check.
 */
export function renderResume(
  header: ResumeHeader,
  doc: TailoredResume,
  limits: RenderLimits = DEFAULT_RENDER_LIMITS,
  now: () => number = () => performance.now(),
): RenderedResume {
  const started = now();
  const inTime = (): void => {
    if (now() - started > limits.timeoutMs) throw new RenderRefusedError('timeout');
  };
  const blocks = layoutResume(header, doc);
  if (blocks.length > limits.maxBlocks) throw new RenderRefusedError('too_many_blocks');
  if (blocks.reduce((n, b) => n + b.text.length, 0) > limits.maxTextChars)
    throw new RenderRefusedError('too_much_text');
  inTime();
  const pdf = renderPdf(blocks, limits.maxPages);
  inTime();
  const docx = renderDocx(blocks);
  inTime();
  if (pdf.length > limits.maxBytes || docx.length > limits.maxBytes)
    throw new RenderRefusedError('too_large');
  return {
    pdf: { bytes: pdf, sha256: sha(pdf), mime: 'application/pdf' },
    docx: {
      bytes: docx,
      sha256: sha(docx),
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    },
    text: sourceText(blocks),
  };
}
