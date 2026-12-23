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
