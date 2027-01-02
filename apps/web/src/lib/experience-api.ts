/**
 * Server-side calls for the Experience bank screens (T-721). The calls live in
 * `@autopilot/app-client/experience` (T-905); web supplies its cookie transport through `call()`
 * and, for a resume upload, the browser's PUT to the signed URL. Fact text is the user's S2 data:
 * it is rendered, never logged.
 */
import * as api from '@autopilot/app-client/experience';
import type {
  FactPatch,
  FactSource,
  ImportStart,
  ItemBody,
} from '@autopilot/app-client/experience';
import type { Call } from '@autopilot/app-client';
import type { ExperienceBank, ResumeImport } from '@autopilot/contracts';
import type { FormOutcome } from './form-api.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ExperienceBank, FactPatch, FactSource, ImportStart, ItemBody };

const via =
  (deps: ApiDeps): Call =>
  (fn) =>
    call(deps, fn);

export const loadBank = (deps: ApiDeps): Promise<Outcome<ExperienceBank>> =>
  api.loadBank(via(deps));

export const loadFactSource = (deps: ApiDeps, factId: string): Promise<Outcome<FactSource>> =>
  api.loadFactSource(via(deps), factId);

export const patchFact = (
  deps: ApiDeps,
  factId: string,
  body: FactPatch,
): Promise<FormOutcome<unknown>> => api.patchFact(via(deps), factId, body);

export const deleteFact = (deps: ApiDeps, factId: string): Promise<FormOutcome<unknown>> =>
  api.deleteFact(via(deps), factId);

export const createFact = (
  deps: ApiDeps,
  itemId: string | null,
  text: string,
  aboutWork?: true,
): Promise<FormOutcome<unknown>> => api.createFact(via(deps), itemId, text, aboutWork);

export const createItem = (
  deps: ApiDeps,
  body: ItemBody & { title: string },
): Promise<FormOutcome<unknown>> => api.createItem(via(deps), body);

export const patchItem = (
  deps: ApiDeps,
  itemId: string,
  body: ItemBody,
): Promise<FormOutcome<unknown>> => api.patchItem(via(deps), itemId, body);

export const deleteItem = (deps: ApiDeps, itemId: string): Promise<FormOutcome<unknown>> =>
  api.deleteItem(via(deps), itemId);

/** The state of one resume import: ids, codes and counts only (T-203). */
export const loadImport = (deps: ApiDeps, importId: string): Promise<Outcome<ResumeImport>> =>
  api.loadImport(via(deps), importId);

export interface ResumeUpload {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/**
 * Uploads a resume the way the practice screen uploads audio: the server holds the bytes, so the
 * browser never talks to storage and the page CSP stays tight.
 */
export function startImport(deps: ApiDeps, file: ResumeUpload): Promise<Outcome<ImportStart>> {
  return api.startImport(
    via(deps),
    { filename: file.filename, contentType: file.contentType, sizeBytes: file.bytes.byteLength },
    {
      put: async (up) =>
        (
          await (deps.fetch ?? fetch)(up.uploadUrl, {
            method: 'PUT',
            headers: up.uploadHeaders,
            body: file.bytes as unknown as BodyInit,
          })
        ).ok,
      clock: { now: Date.now, sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) },
    },
  );
}

/** D11: the text without the part the screen would cut. */
export const screenText = (
  deps: ApiDeps,
  text: string,
): Promise<Outcome<{ result: 'clean' | 'cut' | 'unsure'; text: string }>> =>
  api.screenText(via(deps), text);
