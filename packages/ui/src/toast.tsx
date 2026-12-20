'use client';

/**
 * Toasts (T-719 section 7.9). `ToastRegion` wraps the app once (the shell does it) and provides
 * `useToast()`. Two live regions exist from the first render, because an empty region added later
 * is often not announced: polite (role=status) for info and success, assertive (role=alert) for
 * danger. Success and info dismiss after 6 s (10 s with an action), the timer pauses while the
 * pointer is over a toast or focus is inside it (WCAG 2.2.1), and danger toasts stay until
 * dismissed. At most three show. A toast never carries the only copy of important information.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AlertIcon, CheckIcon, CloseIcon, InfoIcon } from './icons.js';
import { VisuallyHidden } from './components.js';

export type ToastTone = 'info' | 'success' | 'danger';

export interface ToastInput {
  readonly tone: ToastTone;
  readonly title: string;
  readonly description?: string;
  readonly action?: { readonly label: string; readonly onAction: () => void };
}

type ToastFn = (toast: ToastInput) => void;
const ToastContext = createContext<ToastFn>(() => undefined);

/** Shows a toast. A no-op outside a `ToastRegion`, so shared components can call it freely. */
export function useToast(): ToastFn {
  return useContext(ToastContext);
}

const MAX_VISIBLE = 3;
const WITH_ACTION_MS = 10_000;

interface Item extends ToastInput {
  readonly id: number;
}

const ICONS = { info: InfoIcon, success: CheckIcon, danger: AlertIcon } as const;

/** The presentational toast, also used by the visual-test gallery. */
export function ToastView({
  toast,
  onClose,
  onPause,
}: {
  readonly toast: ToastInput;
  readonly onClose: () => void;
  readonly onPause?: (paused: boolean) => void;
}) {
  const Icon = ICONS[toast.tone];
  return (
    <div
      className="ap-toast"
      data-tone={toast.tone}
      onPointerEnter={() => onPause?.(true)}
      onPointerLeave={() => onPause?.(false)}
      onFocus={() => onPause?.(true)}
      onBlur={() => onPause?.(false)}
    >
      <Icon />
      <div className="ap-toast__text">
        <p className="ap-toast__title">{toast.title}</p>
        {toast.description ? <p className="ap-toast__description">{toast.description}</p> : null}
      </div>
      {toast.action ? (
        <button type="button" className="ap-toast__action" onClick={toast.action.onAction}>
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" className="ap-icon-button ap-toast__close" onClick={onClose}>
        <CloseIcon />
        <VisuallyHidden>Dismiss notification</VisuallyHidden>
      </button>
    </div>
  );
}

function TimedToast({
  item,
  durationMs,
  onClose,
}: {
  readonly item: Item;
  readonly durationMs: number;
  readonly onClose: (id: number) => void;
}) {
  const [paused, setPaused] = useState(false);
  const { tone, action } = item;
  useEffect(() => {
    if (tone === 'danger' || paused) return;
    const ms = action ? Math.max(durationMs, WITH_ACTION_MS) : durationMs;
    const timer = setTimeout(() => {
      onClose(item.id);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [tone, action, paused, durationMs, item.id, onClose]);
  return (
    <ToastView
      toast={item}
      onPause={setPaused}
      onClose={() => {
        onClose(item.id);
      }}
    />
  );
}

export function ToastRegion({
  durationMs = 6000,
  children,
}: {
  /** Auto-dismiss time for success and info toasts (tests shorten it). */
  readonly durationMs?: number;
  readonly children: ReactNode;
}) {
  const [items, setItems] = useState<readonly Item[]>([]);
  const seq = useRef(0);
  const toast = useCallback<ToastFn>((t) => {
    seq.current += 1;
    const item = { ...t, id: seq.current };
    setItems((cur) => [...cur, item].slice(-MAX_VISIBLE));
  }, []);
  const close = useCallback((id: number) => {
    setItems((cur) => cur.filter((i) => i.id !== id));
  }, []);
  const value = useMemo(() => toast, [toast]);
  const render = (list: readonly Item[]) =>
    list.map((i) => <TimedToast key={i.id} item={i} durationMs={durationMs} onClose={close} />);
  return (
    <ToastContext value={value}>
      {children}
      <div className="ap-toasts">
        <div role="status" className="ap-toasts__region">
          {render(items.filter((i) => i.tone !== 'danger'))}
        </div>
        <div role="alert" className="ap-toasts__region">
          {render(items.filter((i) => i.tone === 'danger'))}
        </div>
      </div>
    </ToastContext>
  );
}
