/**
 * Today action queue, view model (T-511, doc 07 section 2 "Today"). Pure: no I/O, no clock reads;
 * the page passes `now`. Moved from apps/web/src/today/view.ts (T-905). Needs-you items come from the needs-you API (T-410) and render separately.
 * Here: One-tap applications ready to review, interviews to schedule, follow-ups due.
 * A follow-up is a deterministic rule (no model): submitted or acknowledged, quiet for
 * FOLLOW_UP_AFTER_DAYS. Doc 07: no dark patterns, so a list is shown whole up to a cap and the rest
 * is reached from the Applications page, never hidden behind a count.
 */
import type { ApplicationState } from '@autopilot/contracts';

/** The part of an application Today reads. Web's `TodayApplication` and the list call both fit it. */
export interface TodayApplication {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly state: ApplicationState;
  readonly strength: number | null;
  readonly updatedAt: string;
}

export const FOLLOW_UP_AFTER_DAYS = 7;
export const SECTION_CAP = 10;

export interface TodayEntry {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly href: string;
  /** Plain-language reason this is on the list. */
  readonly note: string;
}

export interface TodaySection {
  readonly entries: readonly TodayEntry[];
  /** Entries beyond the cap, so the page can say "and 3 more". */
  readonly more: number;
}

export interface TodayView {
  readonly oneTap: TodaySection;
  readonly interviews: TodaySection;
  readonly followUps: TodaySection;
}

const DAY_MS = 86_400_000;

export function daysSince(iso: string, now: Date): number {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

function section(
  apps: readonly TodayApplication[],
  note: (a: TodayApplication) => string,
): TodaySection {
  // Oldest waiting first: the item that has waited longest is the most urgent.
  const sorted = [...apps].sort(
    (a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id),
  );
  return {
    entries: sorted.slice(0, SECTION_CAP).map((a) => ({
      id: a.id,
      title: a.title,
      company: a.company,
      href:
        a.state === 'awaiting_review' || a.state === 'approved'
          ? `/review/${a.id}`
          : `/applications/${a.id}`,
      note: note(a),
    })),
    more: Math.max(0, sorted.length - SECTION_CAP),
  };
}

export function buildToday(apps: readonly TodayApplication[], now: Date): TodayView {
  return {
    oneTap: section(
      apps.filter((a) => a.state === 'awaiting_review' || a.state === 'approved'),
      (a) =>
        a.state === 'approved'
          ? 'Approved, ready to submit.'
          : a.strength === null
            ? 'Ready for your review.'
            : `Ready for your review. Strength ${String(Math.round(a.strength))} of 100.`,
    ),
    interviews: section(
      apps.filter((a) => a.state === 'interview_requested'),
      (a) => {
        const d = daysSince(a.updatedAt, now);
        return d === 0
          ? 'They asked for an interview today. Pick a time.'
          : `They asked for an interview ${String(d)} ${plural(d, 'day', 'days')} ago. Pick a time.`;
      },
    ),
    followUps: section(
      apps.filter(
        (a) =>
          (a.state === 'submitted' || a.state === 'acknowledged') &&
          daysSince(a.updatedAt, now) >= FOLLOW_UP_AFTER_DAYS,
      ),
      (a) => `No news for ${String(daysSince(a.updatedAt, now))} days. A short follow-up may help.`,
    ),
  };
}

export const isEmpty = (v: TodayView): boolean =>
  v.oneTap.entries.length + v.interviews.entries.length + v.followUps.entries.length === 0;
