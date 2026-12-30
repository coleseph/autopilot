import type { NativePushRegisterInput } from '@autopilot/contracts';

/** The badge equals the open needs-you count (T-935 D7); never negative, capped at 99. */
export function badgeCount(openNeedsYou: number): number {
  if (!Number.isFinite(openNeedsYou) || openNeedsYou < 0) return 0;
  return Math.min(Math.floor(openNeedsYou), 99);
}

/** Whether a token must be sent again: first token, or one that differs from the last sent. */
export function needsRegister(last: string | null, current: string | null): boolean {
  return current !== null && current !== last;
}

export type TokenBody = NativePushRegisterInput;
