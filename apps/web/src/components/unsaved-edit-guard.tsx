'use client';

import { UNSAVED_EDIT_BLOCK, UNSAVED_EDIT_WARNING } from '@autopilot/app-client/review';
import { useEffect } from 'react';

/** The marker on an edit box the guard watches. */
const GUARD_ATTR = 'data-unsaved-guard';

/** True when any watched edit box holds text other than the text it loaded with. */
export function hasUnsavedEdit(root: ParentNode): boolean {
  return Array.from(root.querySelectorAll<HTMLTextAreaElement>(`textarea[${GUARD_ATTR}]`)).some(
    (box) => box.value !== box.defaultValue,
  );
}

/**
 * What a form submit does while edits may be unsaved: the form that holds the changed box is the
 * save itself; any other form (Approve, Skip) is refused, because it would act on the stored
 * draft and not on what is on screen.
 */
export function submitVerdict(form: ParentNode, root: ParentNode): 'allow' | 'save' | 'block' {
  if (!hasUnsavedEdit(root)) return 'allow';
  return hasUnsavedEdit(form) ? 'save' : 'block';
}

/** The parts of `document` and `window` the guard uses, so a test can stand in for them. */
export interface GuardDoc extends ParentNode {
  addEventListener(type: string, fn: (e: Event) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (e: Event) => void, capture?: boolean): void;
}
export interface GuardWin {
  addEventListener(type: string, fn: (e: Event) => void): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
  alert(text: string): void;
  confirm(text: string): boolean;
}

/**
 * T-745: leaving the review page with an edit that is not saved warns first. A reload or a
 * closed tab gets the browser's own prompt; a link on the page asks before it is followed; a
 * form other than the edit's own (Approve, Skip) is refused. Saving an edit submits its own
 * form, which turns the guard off for that load. Returns the function that removes it.
 */
export function attachUnsavedGuard(doc: GuardDoc, win: GuardWin): () => void {
  let saving = false;
  const onSubmit = (e: Event) => {
    const verdict = submitVerdict(e.target as HTMLFormElement, doc);
    if (verdict === 'block') {
      e.preventDefault();
      win.alert(UNSAVED_EDIT_BLOCK);
    } else if (verdict === 'save') saving = true;
  };
  const onBeforeUnload = (e: Event) => {
    if (saving || !hasUnsavedEdit(doc)) return;
    e.preventDefault();
  };
  const onClick = (e: Event) => {
    const link = (e.target as Element | null)?.closest('a[href]');
    if (!link || saving || e.defaultPrevented || !hasUnsavedEdit(doc)) return;
    if (!win.confirm(UNSAVED_EDIT_WARNING)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  doc.addEventListener('submit', onSubmit, true);
  doc.addEventListener('click', onClick, true);
  win.addEventListener('beforeunload', onBeforeUnload);
  return () => {
    doc.removeEventListener('submit', onSubmit, true);
    doc.removeEventListener('click', onClick, true);
    win.removeEventListener('beforeunload', onBeforeUnload);
  };
}

export function UnsavedEditGuard() {
  useEffect(() => attachUnsavedGuard(document, window), []);
  return null;
}
