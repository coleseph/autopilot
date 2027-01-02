/**
 * Lands a train that passed, one car after the other (T-809, T-887). A car that merges into main with
 * exactly the files the train had there lands at once. One that stack.ts prepared does not merge by
 * itself: its branch first takes main, with the train's own files as the result. That push is what
 * `merge:prep` would make, so the approvals carry, and its own `ci-ok` and `CodeQL` must pass before it
 * lands. The train is not run again, because it tested those very files.
 */
import { isRenumberOnly } from './carry.ts';
import * as github from './github.ts';
import * as train from './train.ts';

/** The commit that a branch, now at `head`, gets when its turn comes. */
export const handover = (head: string, main: string, tree: string): string =>
  train.commitTree(tree, [head, main], 'merge-train: take main, with the files the train tested');

export type Turn = 'land' | 'hand over' | 'handed over' | 'changed';

/**
 * Where the next car stands: `head` is its branch now, `tree` the files the train had after it. A branch
 * that gives main those very files lands, whoever pushed it: that is what was tested. One that only took
 * main since the train left, as `merge:prep` does, changes the same as its car, so it is handed the train's
 * files like the car itself. A passed train of nine was dropped for such a push (T-887).
 */
export function turnOf(car: train.Car, head: string, main: string, tree: string): Turn {
  const fits = train.treeWith(main, head) === tree;
  if (head === car.sha) return fits ? 'land' : 'hand over';
  if (fits) return 'handed over';
  return isRenumberOnly(main, car.sha, head) ? 'hand over' : 'changed';
}

/** What the queue says about the next car. `checks` means that only its own checks are not done yet. */
export type Standing = 'ready' | 'checks' | 'no';

export type Next =
  { readonly do: 'land' | 'hand over' | 'wait' } | { readonly do: 'stop'; readonly why: string };

export function nextCar(turn: Turn, standing: Standing, number: number): Next {
  if (turn === 'changed') return { do: 'stop', why: `#${number} was pushed to` };
  // It conflicts with main until it is handed over, so what the queue says then is about that. Every
  // check and approval is looked at again on the commit that lands.
  if (turn === 'hand over')
    return github.mergeToken() === undefined
      ? { do: 'stop', why: `#${number} needs the merge App to take main` }
      : { do: 'hand over' };
  if (standing === 'ready') return { do: 'land' };
  if (standing === 'checks') return { do: 'wait' };
  return { do: 'stop', why: `#${number} is no longer ready` };
}
