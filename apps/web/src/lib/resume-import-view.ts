/**
 * View model for a resume import (T-721 part 3b). Pure. Fixed plain-language strings; the API's
 * import view carries ids, codes and counts only, so nothing from the resume text is shown here.
 */
import type { ResumeImport, ResumeImportStatus } from '@autopilot/contracts';

/** Steps in order; `failed` is not a step. */
const STEPS: readonly { status: ResumeImportStatus; label: string }[] = [
  { status: 'queued', label: 'Waiting to start' },
  { status: 'extracting', label: 'Reading your resume' },
  { status: 'parsing', label: 'Finding roles and facts' },
  { status: 'merging', label: 'Adding them to your bank' },
  { status: 'review', label: 'Ready for your review' },
];

export const isInProgress = (s: ResumeImportStatus): boolean =>
  s === 'queued' || s === 'extracting' || s === 'parsing' || s === 'merging';

export interface ProgressStep {
  readonly label: string;
  readonly state: 'done' | 'current' | 'todo';
}

/** Where the import is, as a list a screen reader can read in order. */
export function progressSteps(status: ResumeImportStatus): ProgressStep[] {
  if (status === 'failed') return [];
  const at = status === 'done' ? STEPS.length : STEPS.findIndex((s) => s.status === status);
  return STEPS.map((s, i) => ({
    label: s.label,
    state: i < at ? 'done' : i === at ? 'current' : 'todo',
  }));
}

export const IMPORT_ERROR_TEXT: Readonly<Record<string, string>> = {
  file_not_ready: 'The file was not ready. Upload it again.',
  unsupported_file: 'That file type cannot be read. Upload a PDF or a Word document.',
  extraction_failed: 'We could not read that file. Try saving it again as a PDF.',
  extraction_timeout: 'Reading the file took too long. Try a smaller file.',
  encrypted_pdf: 'That PDF is password protected. Remove the password and upload it again.',
  scanned_pdf_no_text:
    'That PDF is a scan with no text we can read. Upload a version with selectable text.',
  xml_entity_rejected: 'That document could not be read safely. Try saving it as a PDF.',
  empty_text: 'We found no text in that file.',
  too_long: 'That resume is too long to import. Try a shorter version.',
  parse_failed: 'We could not pick out your experience. Nothing was added. You can try again.',
  parse_unusable: 'We could not pick out your experience. Nothing was added. You can try again.',
  budget_exceeded: 'You have reached today’s limit for imports. Try again tomorrow.',
};

export const importErrorText = (code: string | null): string =>
  code !== null && Object.hasOwn(IMPORT_ERROR_TEXT, code)
    ? (IMPORT_ERROR_TEXT[code] ?? 'The import failed. Nothing was added.')
    : 'The import failed. Nothing was added.';

/** One sentence on what the finished import did, from counts only. */
export function importSummary(imp: Pick<ResumeImport, 'status' | 'stats' | 'nameCheck'>): string[] {
  const out: string[] = [];
  const s = imp.stats;
  if (s?.duplicate_of !== undefined) {
    out.push('This resume was already imported, so nothing new was added.');
  } else if (s !== null) {
    const added = s.new ?? 0;
    const merged = s.merged ?? 0;
    out.push(
      `${String(added)} new ${added === 1 ? 'fact' : 'facts'} added` +
        (merged > 0 ? `, ${String(merged)} matched facts you already had.` : '.'),
    );
    if ((s.facts_dropped ?? 0) > 0)
      out.push(
        `${String(s.facts_dropped)} ${s.facts_dropped === 1 ? 'line was' : 'lines were'} left out because we could not tie them to your resume.`,
      );
  }
  if (imp.nameCheck === 'mismatch')
    out.push('The name on this resume does not match your account name. Check it is yours.');
  return out;
}

/** Resume uploads: the extension decides the content type the API's policy expects. */
export const RESUME_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const RESUME_MAX_BYTES = 4 * 1024 * 1024;

export function resumeType(filename: string): { ext: string; contentType: string } | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const contentType = RESUME_TYPES[ext];
  return contentType === undefined ? null : { ext, contentType };
}
