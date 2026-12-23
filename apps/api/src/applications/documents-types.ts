/** Rendered resume files (T-704 part 2); the service is in documents.ts. */
import type { ResumeFormat } from '@autopilot/contracts';

export interface ResumeFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly size: number;
  readonly contentBase64: string;
}

export interface DocumentsService {
  resumeFile(userId: string, applicationId: string, format: ResumeFormat): Promise<ResumeFile>;
}

/** A rendered resume recorded as an artifact, with its bytes (T-704 §8). */
export interface RenderedResume {
  readonly fileId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly bytes: Buffer;
}

export interface DocumentsService {
  /**
   * Renders and records the resume without a download audit row, for a fill plan. Null when the
   * application has no tailored resume yet. Refusals are the same 409 and 429 as resumeFile.
   */
  ensureResume(
    userId: string,
    applicationId: string,
    format: ResumeFormat,
  ): Promise<RenderedResume | null>;
}
