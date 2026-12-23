/**
 * Server-side calls for the Experience bank screens (T-721). The API owns every rule (ownership,
 * provenance, limits); this file only carries the visitor's own cookies and CSRF token and returns
 * closed outcomes. Fact text is the user's S2 data: it is rendered, never logged.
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
  filesComplete,
  filesCreateUpload,
  type ExperienceBank,
  type ResumeImport,
} from '@autopilot/contracts';
import { FileNotCleanError, waitForCleanFile } from './file-scan.js';
import { callForm, type FormOutcome } from './form-api.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ExperienceBank };

export function loadBank(deps: ApiDeps): Promise<Outcome<ExperienceBank>> {
  return call(deps, (opts) => callRoute(experienceGet, {}, opts));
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

export function loadFactSource(deps: ApiDeps, factId: string): Promise<Outcome<FactSource>> {
  return call(deps, (opts) => callRoute(experienceFactSource, { params: { factId } }, opts));
}

export type FactPatch = {
  text?: string;
  verified?: boolean;
  neverUse?: boolean;
  isPublic?: boolean;
};

export function patchFact(
  deps: ApiDeps,
  factId: string,
  body: FactPatch,
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) =>
    callRoute(experienceFactUpdate, { params: { factId }, body }, opts),
  );
}

export function deleteFact(deps: ApiDeps, factId: string): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) => callRoute(experienceFactDelete, { params: { factId } }, opts));
}

export function createFact(
  deps: ApiDeps,
  itemId: string | null,
  text: string,
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) =>
    callRoute(experienceFactCreate, { body: { itemId, text } }, opts),
  );
}

type DatePoint = { date: string; precision: 'year' | 'month' };
export interface ItemBody {
  title?: string;
  kind?: 'role' | 'education' | 'volunteer';
  employer?: string | null;
  location?: string | null;
  start?: DatePoint | null;
  end?: DatePoint | null;
  isCurrent?: boolean;
}

export function createItem(
  deps: ApiDeps,
  body: ItemBody & { title: string },
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) => callRoute(experienceItemCreate, { body }, opts));
}

export function patchItem(
  deps: ApiDeps,
  itemId: string,
  body: ItemBody,
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) =>
    callRoute(experienceItemUpdate, { params: { itemId }, body }, opts),
  );
}

export function deleteItem(deps: ApiDeps, itemId: string): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) => callRoute(experienceItemDelete, { params: { itemId } }, opts));
}

/** The state of one resume import: ids, codes and counts only (T-203). */
export function loadImport(deps: ApiDeps, importId: string): Promise<Outcome<ResumeImport>> {
  return call(deps, (opts) => callRoute(experienceImportsGet, { params: { importId } }, opts));
}

export interface ResumeUpload {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/** How an upload ended before the import: started, refused by the scan, or the scan is still running. */
export type ImportStart =
  | { readonly status: 'started'; readonly importId: string }
  | { readonly status: 'not_clean' }
  | { readonly status: 'still_checking' };

/**
 * Uploads a resume the way the practice screen uploads audio: the server holds the bytes, so the
 * browser never talks to storage and the page CSP stays tight. Ask for a signed upload, PUT, queue
 * the scan, wait for the worker's verdict (clean only), then start the import.
 */
export function startImport(deps: ApiDeps, file: ResumeUpload): Promise<Outcome<ImportStart>> {
  return call(deps, async (opts): Promise<ImportStart> => {
    const up = await callRoute(
      filesCreateUpload,
      {
        body: {
          purpose: 'resume',
          filename: file.filename,
          contentType: file.contentType,
          sizeBytes: file.bytes.byteLength,
        },
      },
      opts,
    );
    const put = await (deps.fetch ?? fetch)(up.uploadUrl, {
      method: 'PUT',
      headers: up.uploadHeaders,
      body: file.bytes as unknown as BodyInit,
    });
    if (!put.ok) throw new Error('upload failed');
    await callRoute(filesComplete, { params: { id: up.fileId } }, opts);
    try {
      await waitForCleanFile(opts, up.fileId);
    } catch (err) {
      if (err instanceof FileNotCleanError)
        return { status: err.reason === 'timeout' ? 'still_checking' : 'not_clean' };
      throw err;
    }
    const imp = await callRoute(experienceImportsCreate, { body: { fileId: up.fileId } }, opts);
    return { status: 'started', importId: imp.id };
  });
}
