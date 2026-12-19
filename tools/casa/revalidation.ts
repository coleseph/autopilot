/**
 * CASA revalidation reminder (T-513 AC 3). Google requires reverification and a new security
 * assessment at least every 12 months after the Letter of Validation. The scheduled-security
 * workflow runs this daily; from 11 months after the LOV it exits 1 and the workflow opens (or
 * comments on) one issue. Usage: node --experimental-strip-types tools/casa/revalidation.ts [status.json]
 */
import { readFileSync } from 'node:fs';

export const REMIND_AFTER_MONTHS = 11;

export interface CasaStatus {
  letterOfValidationOn: string | null;
}

/** The first day the reminder is due, or null when there is no Letter of Validation yet. */
export function reminderDue(status: CasaStatus): Date | null {
  const lov = status.letterOfValidationOn;
  if (lov === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lov)) throw new Error('letterOfValidationOn must be YYYY-MM-DD');
  const d = new Date(`${lov}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error('letterOfValidationOn is not a date');
  const due = new Date(d);
  due.setUTCMonth(due.getUTCMonth() + REMIND_AFTER_MONTHS);
  // A month without that day (31 Jan + 1 month) rolls into the next month; clamp back to its end.
  if (due.getUTCDate() !== d.getUTCDate()) due.setUTCDate(0);
  return due;
}

export function isDue(status: CasaStatus, today: Date): boolean {
  const due = reminderDue(status);
  return due !== null && today.getTime() >= due.getTime();
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const path = process.argv[2] ?? 'docs/security/casa/status.json';
  const status = JSON.parse(readFileSync(path, 'utf8')) as CasaStatus;
  const due = reminderDue(status);
  if (due === null) {
    console.log('No Letter of Validation recorded yet; nothing to remind.');
  } else if (isDue(status, new Date())) {
    console.log(
      `CASA revalidation due: reminder date ${due.toISOString().slice(0, 10)} has passed.`,
    );
    process.exit(1);
  } else {
    console.log(`Next CASA revalidation reminder: ${due.toISOString().slice(0, 10)}.`);
  }
}
