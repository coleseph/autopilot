/**
 * T-1018 (ADR-0043): Gmail stays switched off in prod until Google has approved it. The record is
 * docs/security/casa/status.json: the Letter of Validation, the restricted-scope approval and the answer to
 * lawyer question 39 (Google's Workspace AI Tools Addendum) are all dated, and `gmailOffered` is true. Anything
 * unreadable or missing means off, so a damaged file never switches Gmail on.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STATUS = fileURLToPath(new URL('../../docs/security/casa/status.json', import.meta.url));
const RECORDS = ['letterOfValidationOn', 'restrictedScopeApprovedOn', 'addendumAnswerRecordedOn'];

export function gmailMayBeOffered(path: string = STATUS): boolean {
  try {
    const s: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof s !== 'object' || s === null) return false;
    const o = s as Record<string, unknown>;
    return (
      o['gmailOffered'] === true &&
      RECORDS.every((k) => typeof o[k] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o[k]))
    );
  } catch {
    return false;
  }
}
