'use server';

import type { ActionResult } from '@autopilot/ui';
import { resumeFailureText } from '@autopilot/app-client/experience';
import { loadFirstResumeFile } from '../../../../lib/experience-notes-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

/** The SHA-256 of the bytes as lower-case hex, by Web Crypto. */
async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const fail = (message: string): ActionResult => ({ ok: false, summary: [message] });

/**
 * The first resume as a file. It is rendered on request and never stored, so a deleted line is not
 * in a file of ours. The bytes are checked against the API's digest before the browser saves them.
 */
export async function downloadFirstResumeAction(
  _previous: ActionResult,
  form: FormData,
): Promise<ActionResult> {
  await requireSession();
  const format = form.get('format') === 'docx' ? 'docx' : 'pdf';
  const out = await loadFirstResumeFile(await serverDeps(), format);
  if (!out.ok) return fail(resumeFailureText(out.code, out.reason));
  const { file } = { file: out.value };
  const bytes = Uint8Array.from(Buffer.from(file.contentBase64, 'base64'));
  if ((await sha256Hex(bytes)) !== file.sha256 || bytes.length !== file.size)
    return fail(resumeFailureText(null, 'unavailable'));
  return {
    ok: true,
    message: `Your resume is downloading as a ${format === 'pdf' ? 'PDF' : 'Word'} file.`,
    download: {
      filename: file.filename,
      mimeType: file.mimeType,
      contentBase64: file.contentBase64,
    },
  };
}
