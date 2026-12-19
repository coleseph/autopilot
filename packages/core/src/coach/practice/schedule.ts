/**
 * Spaced repetition for practice questions (T-602 design §6). Leitner boxes 1 to 5, pure.
 * Under 60: back to box 1. 60 to 79: same box. 80 and up: one box up.
 */
export const BOXES = [1, 2, 3, 4, 5] as const;
export type Box = (typeof BOXES)[number];
export const BOX_INTERVAL_DAYS: Readonly<Record<Box, number>> = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 14 };

export const isBox = (n: number): n is Box => (BOXES as readonly number[]).includes(n);

export function nextBox(box: Box, overall: number): Box {
  if (overall < 60) return 1;
  if (overall < 80) return box;
  return box === 5 ? 5 : ((box + 1) as Box);
}

export function dueAt(now: Date, box: Box): Date {
  return new Date(now.getTime() + BOX_INTERVAL_DAYS[box] * 86_400_000);
}

export interface ScheduleState {
  readonly box: Box;
  readonly dueAt: Date;
}

/** A question never practised starts in box 1; after an answer the box moves and the due date follows. */
export function afterAnswer(prev: Box | null, overall: number, now: Date): ScheduleState {
  const box = nextBox(prev ?? 1, overall);
  return { box, dueAt: dueAt(now, box) };
}

const KEY = /^(pack|req|common):[A-Za-z0-9_-]{1,64}$/;
export const isQuestionKey = (s: string): boolean => KEY.test(s);
