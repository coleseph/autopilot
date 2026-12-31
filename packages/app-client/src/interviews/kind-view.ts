/**
 * What an interview's kind looks like on a screen (T-845): the reviewed pack, a plan fitted to the
 * days left, and the notes for a machine-scored step. Plain data; web and the phone only render it.
 */
import type { InterviewItem } from '@autopilot/contracts';
import {
  ACCOMMODATION_NOTE,
  INTERVIEW_KINDS,
  KIND_PACKS,
  NO_PROXY_NOTE,
  planFor,
  type InterviewKind,
} from '@autopilot/core';

export interface KindChoice {
  readonly id: InterviewKind;
  readonly label: string;
}

/** Every kind a person can pick, in the order the pack lists them. */
export const KIND_CHOICES: readonly KindChoice[] = INTERVIEW_KINDS.map((id) => ({
  id,
  label: KIND_PACKS[id].label,
}));

export interface KindDay {
  readonly day: number;
  readonly steps: readonly { readonly title: string; readonly minutes: number }[];
}

export interface KindView {
  readonly kind: InterviewKind;
  readonly label: string;
  /** Who set it: the invitation's words (the person can change it) or the person. */
  readonly sourceNote: string;
  readonly expect: string;
  readonly length: string;
  readonly judged: readonly string[];
  readonly planTitle: string;
  readonly plan: readonly KindDay[];
  readonly ask: readonly string[];
  readonly practice: string;
  readonly machine: boolean;
  /** For a machine-scored kind: how to ask for an adjustment, and that Autopilot takes no step for you. */
  readonly notes: readonly string[];
}

const DAY = 86_400_000;
const PRACTICE_TEXT = {
  spoken: 'Practise out loud, with a timer.',
  written: 'Practise in writing.',
  timed_written: 'Practise in writing, against the clock.',
  none: 'There is nothing to practise here; use the plan to prepare.',
} as const;

export function daysLeftOf(scheduledAt: string | null, now: Date): number {
  if (scheduledAt === null) return 7;
  return Math.max(0, Math.floor((Date.parse(scheduledAt) - now.getTime()) / DAY));
}

function lengthText([lo, hi]: readonly [number, number]): string {
  const fmt = (m: number) =>
    m >= 120 ? `${String(Math.round(m / 60))} hours` : `${String(m)} minutes`;
  return lo === hi ? fmt(lo) : `${fmt(lo)} to ${fmt(hi)}`;
}

export function kindViewOf(i: InterviewItem, now: Date): KindView | null {
  const kind = i.kind ?? null;
  if (kind === null) return null;
  const pack = KIND_PACKS[kind];
  const left = daysLeftOf(i.scheduledAt, now);
  const steps = planFor(kind, left);
  const days = [...new Set(steps.map((s) => s.day))].map((day) => ({
    day,
    steps: steps.filter((s) => s.day === day).map(({ title, minutes }) => ({ title, minutes })),
  }));
  const span = Math.max(...steps.map((s) => s.day));
  return {
    kind,
    label: pack.label,
    sourceNote:
      i.kindSource === 'chosen'
        ? 'You chose this kind.'
        : 'We guessed this kind from the invitation. If it is wrong, change it below.',
    expect: pack.expect,
    length: lengthText(pack.minutes),
    judged: pack.judged,
    planTitle: span === 1 ? 'Your plan for today' : `Your ${String(span)}-day plan`,
    plan: days,
    ask: pack.ask,
    practice: PRACTICE_TEXT[pack.practice],
    machine: pack.machine,
    notes: pack.machine ? [ACCOMMODATION_NOTE, NO_PROXY_NOTE] : [NO_PROXY_NOTE],
  };
}
