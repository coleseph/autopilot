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

/**
 * T-745: leaving the review page with an edit that is not saved warns first. A reload or a
 * closed tab gets the browser's own prompt; a link on the page asks before it is followed.
 * Saving an edit submits its form, which turns the guard off for that load.
 */
export function UnsavedEditGuard() {
  useEffect(() => {
    let saving = false;
    const onSubmit = (e: Event) => {
      const verdict = submitVerdict(e.target as HTMLFormElement, document);
      if (verdict === 'block') {
        e.preventDefault();
        window.alert(UNSAVED_EDIT_BLOCK);
      } else if (verdict === 'save') saving = true;
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (saving || !hasUnsavedEdit(document)) return;
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest('a[href]');
      if (!link || saving || e.defaultPrevented || !hasUnsavedEdit(document)) return;
      if (!window.confirm(UNSAVED_EDIT_WARNING)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('submit', onSubmit, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);
  return null;
}
