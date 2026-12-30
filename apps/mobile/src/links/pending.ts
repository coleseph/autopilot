/**
 * A link tapped while signed out (T-915). Only the resolved route is kept, in memory, for one
 * sign-in: the raw URL is never stored, and a restart forgets it. The sign-in screen calls
 * `holdRoute` when it shows, and the session calls `takeRoute` once signed in.
 */
let held: string | null = null;

export function holdRoute(route: string): void {
  held = route;
}

/** Returns the held route once and clears it. */
export function takeRoute(): string | null {
  const r = held;
  held = null;
  return r;
}
