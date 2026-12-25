'use client';

/**
 * Client parts of the shell (T-719 section 5): the navigation drawer and the account menu. They
 * are the only shell pieces that need state; the frame around them is a server component and
 * works without JavaScript (the Menu control is a link to /menu until hydration upgrades it).
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cx } from './classnames.js';
import { ChevronDownIcon, CloseIcon, MenuIcon } from './icons.js';
import { VisuallyHidden } from './components.js';

/** Two letters for the avatar: the initials of a name, or the first letter of an email. */
export function initialsOf(label: string): string {
  const words = label
    .split(/[\s@._-]+/u)
    .filter((w) => w !== '')
    .slice(0, 2);
  const out = words.map((w) => w.charAt(0).toUpperCase()).join('');
  return out === '' ? '?' : out;
}

function MenuTrigger({
  hydrated,
  open,
  id,
  fallbackHref,
  onOpen,
}: {
  readonly hydrated: boolean;
  readonly open: boolean;
  readonly id: string;
  readonly fallbackHref: string;
  readonly onOpen: () => void;
}) {
  if (!hydrated) {
    return (
      <a className="ap-topbar__menu" href={fallbackHref}>
        <MenuIcon />
        Menu
      </a>
    );
  }
  return (
    <button
      type="button"
      className="ap-topbar__menu"
      aria-expanded={open}
      aria-controls={id}
      onClick={onOpen}
    >
      <MenuIcon />
      Menu
    </button>
  );
}

function DrawerDialog({
  dialog,
  id,
  open,
  onClose,
  children,
}: {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly id: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <dialog
      ref={dialog}
      id={id}
      className="ap-drawer"
      aria-label="Menu"
      onClose={onClose}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) onClose();
      }}
    >
      <div className="ap-drawer__head">
        <span className="ap-shell__brand">Autopilot</span>
        <button type="button" className="ap-icon-button" onClick={onClose}>
          <CloseIcon />
          <VisuallyHidden>Close menu</VisuallyHidden>
        </button>
      </div>
      {open ? children : null}
    </dialog>
  );
}

/**
 * A modal navigation drawer. Before hydration, and without JavaScript, the trigger is a link to
 * `fallbackHref`. After hydration it is a button that opens a native modal <dialog>: focus moves
 * in and is trapped by the platform, Escape or Close dismiss it and focus returns to the trigger.
 * It also closes when a link inside is followed or `pathname` changes.
 */
export function NavDrawer({
  fallbackHref,
  pathname,
  children,
}: {
  readonly fallbackHref: string;
  /** The current path from the router; a change closes the drawer. */
  readonly pathname: string;
  readonly children: ReactNode;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    setHydrated(true);
  }, []);
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open, hydrated]);

  return (
    <>
      <MenuTrigger
        hydrated={hydrated}
        open={open}
        id={id}
        fallbackHref={fallbackHref}
        onOpen={() => {
          setOpen(true);
        }}
      />
      {hydrated ? (
        <DrawerDialog
          dialog={dialog}
          id={id}
          open={open}
          onClose={() => {
            setOpen(false);
          }}
        >
          {children}
        </DrawerDialog>
      ) : null}
    </>
  );
}

/**
 * Who is signed in, as a disclosure: a button with the initials that opens a small panel holding
 * `children` (Settings, Sign out). Escape closes it and returns focus to the button; so does a
 * click outside.
 */
export function AccountMenu({
  label,
  secondary,
  placement = 'down',
  children,
}: {
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly placement?: 'up' | 'down';
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      setOpen(false);
      button.current?.focus();
    }
  };
  return (
    <div className="ap-account" ref={root} onKeyDown={onKeyDown} data-placement={placement}>
      <button
        type="button"
        ref={button}
        className={cx('ap-account__button')}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        <span className="ap-account__avatar" aria-hidden="true">
          {initialsOf(label)}
        </span>
        <span className="ap-account__name">
          <span>{label}</span>
          {secondary ? <span className="ap-account__secondary">{secondary}</span> : null}
        </span>
        <ChevronDownIcon />
      </button>
      <div id={id} className="ap-account__panel" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
