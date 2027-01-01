/**
 * The watch script's whole job (T-754 D17, section 3 step 7): say what kind of page this is, so the
 * site's final confirmation can be seen after the person pressed Submit. It writes nothing, presses
 * nothing and leaves nothing behind. Its answer is the page kind and nothing else: no address, no
 * title, no text.
 *
 * It looks for password and code fields first and answers `account` without reading further.
 */
import { captureDomSnapshot } from '../dom/snapshot.js';
import { atPinnedPlace, type StepSpec, type StepTenant } from './fill-step.js';
import { pageKindOf, type PageKind } from './page-kind.js';

export const ACCOUNT_SELECTOR =
  'input[type="password"],input[autocomplete~="one-time-code"],input[autocomplete~="current-password"],input[autocomplete~="new-password"]';

export interface WatchedDocument {
  querySelector(selector: string): unknown;
}

export type WatchAnswer = PageKind | 'wrong_place';

export function watchPage(
  doc: WatchedDocument,
  href: string,
  spec: StepSpec,
  pinned: StepTenant,
): WatchAnswer {
  if (!atPinnedPlace(href, spec, pinned)) return 'wrong_place';
  if (doc.querySelector(ACCOUNT_SELECTOR) !== null) return 'account';
  return pageKindOf(captureDomSnapshot(doc as Document), spec);
}
