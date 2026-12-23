'use client';

/**
 * Dialogs (T-719 section 7.10) on the native <dialog>: `showModal()` gives the focus trap, the
 * inert page and Escape for free. The backdrop does not close it (that would lose typed input).
 * Focus goes to the first control in the body, or to an element marked `data-autofocus`, and
 * returns to the opener on close. Body content renders only while open.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button, VisuallyHidden } from './components.js';
import { CloseIcon } from './icons.js';

/** The visible dialog surface; `Dialog` puts it in a native dialog, the gallery shows it open. */
export function DialogPanel({
  titleId,
  descriptionId,
  title,
  description,
  onClose,
  footer,
  children,
}: {
  readonly titleId: string;
  readonly descriptionId: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly onClose: () => void;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="ap-dialog__panel">
      <div className="ap-dialog__head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="ap-icon-button" onClick={onClose}>
          <CloseIcon />
          <VisuallyHidden>Close</VisuallyHidden>
        </button>
      </div>
      {description ? (
        <p className="ap-dialog__description" id={descriptionId}>
          {description}
        </p>
      ) : null}
      <div className="ap-dialog__body">{children}</div>
      {footer ? <div className="ap-dialog__footer">{footer}</div> : null}
    </div>
  );
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
      document.body.classList.add('ap-scroll-lock');
    }
    if (!open && d.open) d.close();
    return () => {
      document.body.classList.remove('ap-scroll-lock');
    };
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="ap-dialog"
      aria-labelledby={titleId}
      {...(description ? { 'aria-describedby': descriptionId } : {})}
      onClose={() => {
        onOpenChange(false);
      }}
    >
      {open ? (
        <DialogPanel
          titleId={titleId}
          descriptionId={descriptionId}
          title={title}
          description={description}
          footer={footer}
          onClose={() => {
            onOpenChange(false);
          }}
        >
          {children}
        </DialogPanel>
      ) : null}
    </dialog>
  );
}

/**
 * For destructive or hard-to-undo actions. The confirm button repeats the verb ("Revoke session",
 * never "OK"), is a danger button, and is not focused by default: Cancel is. It acts at once.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  pending = false,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly pending?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      {...(description ? { description } : {})}
      footer={
        <>
          <Button
            variant="secondary"
            data-autofocus=""
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button variant="danger" pending={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
