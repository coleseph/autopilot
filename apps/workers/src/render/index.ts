/**
 * Resume renderer (T-402): a validated TailoredResume becomes a text-based PDF and a DOCX, each
 * with a content hash. Rendering never calls a model and adds no content of its own.
 */
import { createHash } from 'node:crypto';
import type { TailoredResume } from '@autopilot/core';
import { renderDocx } from './docx.js';
import { layoutResume, sourceText, type ResumeHeader } from './layout.js';
import { renderPdf } from './pdf.js';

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

export function renderResume(header: ResumeHeader, doc: TailoredResume): RenderedResume {
  const blocks = layoutResume(header, doc);
  const pdf = renderPdf(blocks);
  const docx = renderDocx(blocks);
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
