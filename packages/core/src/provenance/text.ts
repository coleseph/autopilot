/** Small text helpers shared by the provenance checks. */

/** Linear-time edge trims (an anchored `[...]+$` regex backtracks on long runs). */
export function trimEnd(s: string, drop: (c: string) => boolean): string {
  let end = s.length;
  while (end > 0 && drop(s.charAt(end - 1))) end--;
  return s.slice(0, end);
}
export function trimStart(s: string, drop: (c: string) => boolean): string {
  let start = 0;
  while (start < s.length && drop(s.charAt(start))) start++;
  return s.slice(start);
}
