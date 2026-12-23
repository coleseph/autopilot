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
  experienceItemCreate,
  experienceItemDelete,
  experienceItemUpdate,
  type ExperienceBank,
} from '@autopilot/contracts';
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
