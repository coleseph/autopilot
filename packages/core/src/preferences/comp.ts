export type CompBasis = 'base' | 'total';

/** A floor above the target is a mistake the UI should catch, so the API rejects it. */
export function compRangeValid(floor: number | null, target: number | null): boolean {
  return floor === null || target === null || floor <= target;
}

/** True when an advertised range could meet the user's floor (any overlap counts). Null pay never knocks a job out. */
export function meetsCompFloor(floor: number | null, jobMax: number | null): boolean {
  return floor === null || jobMax === null || jobMax >= floor;
}
