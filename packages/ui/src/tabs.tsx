'use client';

/**
 * Tabs (T-719 section 7.3). `LinkTabs` switch between URLs and use no ARIA tab roles (links do
 * not have arrow-key behaviour); `Tabs` switch panels inside one page with the WAI-ARIA tabs
 * pattern. Both render the right content on the server, so they work before hydration.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Badge } from './components.js';

export interface LinkTab {
  readonly href: string;
  readonly label: string;
  readonly current?: boolean;
  /** A count shown as a badge. */
  readonly count?: number;
}

export function LinkTabs({
  label,
  items,
}: {
  readonly label: string;
  readonly items: readonly LinkTab[];
}) {
  return (
    <nav aria-label={label} className="ap-linktabs">
      <ul>
        {items.map((t) => (
          <li key={t.href}>
            <a href={t.href} {...(t.current ? { 'aria-current': 'page' as const } : {})}>
              {t.label}
              {t.count === undefined ? null : <Badge>{String(t.count)}</Badge>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly panel: ReactNode;
}

/** The index a navigation key moves to, or -1 when the key is not one of them. */
function keyTarget(key: string, index: number, count: number): number {
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}

function TabButton({
  tab,
  base,
  selected,
  register,
  onChoose,
}: {
  readonly tab: TabItem;
  readonly base: string;
  readonly selected: boolean;
  readonly register: (el: HTMLButtonElement | null) => void;
  readonly onChoose: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={`${base}-tab-${tab.id}`}
      aria-selected={selected}
      aria-controls={`${base}-panel-${tab.id}`}
      tabIndex={selected ? 0 : -1}
      ref={register}
      onClick={onChoose}
    >
      {tab.label}
    </button>
  );
}

function TabPanel({
  tab,
  base,
  selected,
}: {
  readonly tab: TabItem;
  readonly base: string;
  readonly selected: boolean;
}) {
  return (
    <div
      role="tabpanel"
      id={`${base}-panel-${tab.id}`}
      aria-labelledby={`${base}-tab-${tab.id}`}
      tabIndex={0}
      hidden={!selected}
      className="ap-tabs__panel"
    >
      {tab.panel}
    </div>
  );
}

export function Tabs({
  label,
  tabs,
  defaultId,
  syncToHash = false,
}: {
  readonly label: string;
  readonly tabs: readonly TabItem[];
  readonly defaultId?: string;
  /** Keep the selected tab in the URL hash (shareable, survives reload). */
  readonly syncToHash?: boolean;
}) {
  const base = useId().replaceAll(':', '');
  const first = tabs[0]?.id ?? '';
  const [selected, setSelected] = useState(defaultId ?? first);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    if (!syncToHash) return;
    const id = window.location.hash.slice(1);
    if (tabs.some((t) => t.id === id)) setSelected(id);
  }, [syncToHash, tabs]);
  const choose = (id: string, focus: boolean) => {
    setSelected(id);
    if (syncToHash) window.history.replaceState(null, '', `#${id}`);
    if (focus) buttons.current.get(id)?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const index = tabs.findIndex((t) => t.id === selected);
    const next = keyTarget(e.key, index, tabs.length);
    const target = tabs[next];
    if (target) {
      e.preventDefault();
      choose(target.id, true);
    }
  };
  return (
    <div className="ap-tabs">
      <div role="tablist" aria-label={label} className="ap-tabs__list" onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <TabButton
            key={t.id}
            tab={t}
            base={base}
            selected={t.id === selected}
            register={(el) => {
              if (el) buttons.current.set(t.id, el);
              else buttons.current.delete(t.id);
            }}
            onChoose={() => {
              choose(t.id, false);
            }}
          />
        ))}
      </div>
      {tabs.map((t) => (
        <TabPanel key={t.id} tab={t} base={base} selected={t.id === selected} />
      ))}
    </div>
  );
}
