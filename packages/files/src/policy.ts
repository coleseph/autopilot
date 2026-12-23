/**
 * Upload policy per purpose (T-109 S1, ASVS V5.1.1). Every upload must match one rule on
 * extension, declared content type AND sniffed content. SVG, HTML and other active content
 * are never listed, so they are rejected everywhere (TM-FIL-03).
 */
export type SniffedKind = 'pdf' | 'docx' | 'text' | 'webm' | 'ogg' | 'wav' | 'mp3' | 'mp4';
export type ClientPurpose = 'resume' | 'writing_sample' | 'audio';

export interface TypeRule {
  kind: SniffedKind;
  extensions: string[];
  contentTypes: string[];
}
export interface PurposePolicy {
  maxBytes: number;
  /** DOCX only: total uncompressed size and entry count caps (zip bombs). */
  maxUnpackedBytes: number;
  maxEntries: number;
  types: TypeRule[];
}

const MiB = 1024 * 1024;
const PDF: TypeRule = { kind: 'pdf', extensions: ['pdf'], contentTypes: ['application/pdf'] };
const DOCX: TypeRule = {
  kind: 'docx',
  extensions: ['docx'],
  contentTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
};
const TEXT: TypeRule = {
  kind: 'text',
  extensions: ['txt', 'md'],
  contentTypes: ['text/plain', 'text/markdown'],
};

export const UPLOAD_POLICY: Record<ClientPurpose, PurposePolicy> = {
  resume: { maxBytes: 4 * MiB, maxUnpackedBytes: 50 * MiB, maxEntries: 500, types: [PDF, DOCX] },
  writing_sample: {
    maxBytes: 2 * MiB,
    maxUnpackedBytes: 20 * MiB,
    maxEntries: 500,
    types: [PDF, DOCX, TEXT],
  },
  audio: {
    maxBytes: 50 * MiB,
    maxUnpackedBytes: 0,
    maxEntries: 0,
    types: [
      { kind: 'webm', extensions: ['webm'], contentTypes: ['audio/webm'] },
      { kind: 'ogg', extensions: ['ogg', 'oga'], contentTypes: ['audio/ogg'] },
      { kind: 'wav', extensions: ['wav'], contentTypes: ['audio/wav', 'audio/x-wav'] },
      { kind: 'mp3', extensions: ['mp3'], contentTypes: ['audio/mpeg'] },
      { kind: 'mp4', extensions: ['m4a'], contentTypes: ['audio/mp4'] },
    ],
  },
};

export class UploadRejected extends Error {
  constructor(
    readonly reason: 'type' | 'size' | 'content' | 'unpacked',
    message: string,
  ) {
    super(message);
    this.name = 'UploadRejected';
  }
}

export function extensionOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Pre-upload check on what the client declares. Returns the matching rule. */
export function matchDeclared(
  purpose: ClientPurpose,
  filename: string,
  contentType: string,
  sizeBytes: number,
): TypeRule {
  const policy = UPLOAD_POLICY[purpose];
  if (sizeBytes > policy.maxBytes)
    throw new UploadRejected('size', `File exceeds ${policy.maxBytes} bytes`);
  const ext = extensionOf(filename);
  const type = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const rule = policy.types.find(
    (t) => t.extensions.includes(ext) && t.contentTypes.includes(type),
  );
  if (!rule) throw new UploadRejected('type', 'File type not allowed for this purpose');
  return rule;
}
