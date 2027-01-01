/**
 * Calls for the Experience bank and resume import (T-721), moved from
 * apps/web/src/lib/experience-api.ts (T-905, for T-922). The API owns every rule (ownership,
 * provenance, limits); this file carries typed calls and returns closed outcomes. Fact text is the
 * user's S2 data: it is rendered, never logged. The signed-URL PUT is the caller's (`io.put`), so
 * this package has no fetch of its own.
 */
import {
  callRoute,
  experienceFactCreate,
  experienceFactDelete,
  experienceFactSource,
  experienceFactUpdate,
  experienceGet,
  experienceImportsCreate,
  experienceImportsGet,
  experienceItemCreate,
  experienceItemDelete,
  experienceItemUpdate,
  experienceScreen,
  type ExperienceBank,
  type ResumeImport,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import { FileNotCleanError, uploadFile, type Clock, type UploadTarget } from '../files.js';
import { callForm, type FormOutcome } from '../form.js';
import type { Outcome } from '../outcome.js';

export type { ExperienceBank };

export function loadBank(call: Call): Promise<Outcome<ExperienceBank>> {
  return call((opts) => callRoute(experienceGet, {}, opts));
}

/**
 * The resume text around a fact, shown only while the import's text is staged (24 hours, ADR-0026
 * amendment). Afterwards the API answers `expired`: the fact and its provenance stay.
 */
export type FactSource =
  | {
      readonly status: 'available';
      readonly before: string;
      readonly quote: string;
      readonly after: string;
    }
  | { readonly status: 'expired' };

export function loadFactSource(call: Call, factId: string): Promise<Outcome<FactSource>> {
  return call((opts) => callRoute(experienceFactSource, { params: { factId } }, opts));
}

export type FactPatch = {
  text?: string;
  /** T-741 D11: the person said an unsure text is about their work. */
  aboutWork?: true;
  verified?: boolean;
  neverUse?: boolean;
  isPublic?: boolean;
};

export function patchFact(
  call: Call,
  factId: string,
  body: FactPatch,
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) =>
    callRoute(experienceFactUpdate, { params: { factId }, body }, opts),
  );
}

export function deleteFact(call: Call, factId: string): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) => callRoute(experienceFactDelete, { params: { factId } }, opts));
}

export function createFact(
  call: Call,
  itemId: string | null,
  text: string,
  aboutWork?: true,
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) =>
    callRoute(
      experienceFactCreate,
      { body: { itemId, text, ...(aboutWork === undefined ? {} : { aboutWork }) } },
      opts,
    ),
  );
}

type DatePoint = { date: string; precision: 'year' | 'month' };
export interface ItemBody {
  title?: string;
  aboutWork?: true;
  kind?: 'role' | 'education' | 'volunteer' | 'project';
  employer?: string | null;
  location?: string | null;
  start?: DatePoint | null;
  end?: DatePoint | null;
  isCurrent?: boolean;
}

export function createItem(
  call: Call,
  body: ItemBody & { title: string },
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) => callRoute(experienceItemCreate, { body }, opts));
}

export function patchItem(
  call: Call,
  itemId: string,
  body: ItemBody,
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) =>
    callRoute(experienceItemUpdate, { params: { itemId }, body }, opts),
  );
}

export function deleteItem(call: Call, itemId: string): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) => callRoute(experienceItemDelete, { params: { itemId } }, opts));
}

/** The state of one resume import: ids, codes and counts only (T-203). */
export function loadImport(call: Call, importId: string): Promise<Outcome<ResumeImport>> {
  return call((opts) => callRoute(experienceImportsGet, { params: { importId } }, opts));
}

/** What is known about a picked resume before its bytes are read: the name, type and size. */
export interface ResumeMeta {
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

/** What the platform supplies: the PUT to the signed URL, and the clock for the scan wait. */
export interface ImportIo {
  readonly put: (target: UploadTarget) => Promise<boolean>;
  readonly clock: Clock;
}

/** How an upload ended before the import: started, refused by the scan, or the scan is still running. */
export type ImportStart =
  | { readonly status: 'started'; readonly importId: string }
  | { readonly status: 'not_clean' }
  | { readonly status: 'still_checking' };

/**
 * Uploads a resume: ask for a signed upload, PUT (the caller's), queue the scan, wait for the
 * worker's verdict (clean only), then start the import.
 */
export function startImport(
  call: Call,
  file: ResumeMeta,
  io: ImportIo,
): Promise<Outcome<ImportStart>> {
  return call(async (opts): Promise<ImportStart> => {
    let fileId: string;
    try {
      fileId = await uploadFile(
        opts,
        { meta: { purpose: 'resume', ...file }, put: io.put },
        io.clock,
      );
    } catch (err) {
      if (err instanceof FileNotCleanError)
        return { status: err.reason === 'timeout' ? 'still_checking' : 'not_clean' };
      throw err;
    }
    const imp = await callRoute(experienceImportsCreate, { body: { fileId } }, opts);
    return { status: 'started', importId: imp.id };
  });
}

/** D11: the text without the part the screen would cut, for a form to offer. Pure on the server. */
export function screenText(
  call: Call,
  text: string,
): Promise<Outcome<{ result: 'clean' | 'cut' | 'unsure'; text: string }>> {
  return call((opts) => callRoute(experienceScreen, { body: { text } }, opts));
}
