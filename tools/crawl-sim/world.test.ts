import { describe, expect, it } from 'vitest';
import { FULL_SIZE } from './sizes.js';
import { DAY_MS, SEED_MIX, World } from './world.js';

const START = Date.parse('2027-01-05T10:00:00.000Z');
const make = (boards: number, more: object = {}): World =>
  new World({ seed: 832, boards, startMs: START, ...more });

describe('T-832 the simulated world of employers and postings', () => {
  it('holds over 300,000 postings on 10,000 boards, in the mix the product is seeded with', () => {
    const world = make(10_000, FULL_SIZE.world);
    expect(world.boards).toHaveLength(10_000);
    expect(world.listedCount()).toBeGreaterThan(300_000);
    expect(world.listedCount()).toBeLessThan(500_000);
    for (const row of SEED_MIX) {
      const share = world.boards.filter((b) => b.ats === row.ats).length / 10_000;
      expect(Math.abs(share - row.share), row.ats).toBeLessThan(0.001);
    }
    const sizes = world.boards.map((b) => b.postings.length).sort((a, b) => b - a);
    expect(sizes.slice(0, 3)).toEqual([5_000, 4_000, 2_500]);
    expect(world.boards.filter((b) => b.dead).length).toBeGreaterThan(100);
    expect(world.boards.filter((b) => !b.dead && b.postings.length === 0).length).toBeGreaterThan(
      300,
    );
  });

  it('is the same world for the same seed and another for another', () => {
    const ids = (w: World): string[] =>
      w.boards.flatMap((b) => b.postings.map((p) => `${b.slug}/${w.externalId(b, p.n)}/${p.flaw}`));
    expect(ids(make(300))).toEqual(ids(make(300)));
    expect(ids(make(300))).not.toEqual(ids(new World({ seed: 833, boards: 300, startMs: START })));
  });

  it('gives every posting of a hiring system its own id', () => {
    const world = make(2_000);
    for (const row of SEED_MIX) {
      const ids = world.boards
        .filter((b) => b.ats === row.ats)
        .flatMap((b) => b.postings.map((p) => world.externalId(b, p.n)));
      expect(new Set(ids).size, row.ats).toBe(ids.length);
    }
  });

  // Each employer edits at its own time of day, so ten days hold nine edits for nearly all.
  it('edits, adds and takes down a few postings of each board a day, and remembers what it took down', () => {
    const world = make(2_000);
    const before = world.listedCount();
    const born = new Set(
      world.boards.flatMap((b) => b.postings.map((p) => `${b.slug}/${String(p.n)}`)),
    );
    for (const b of world.boards) for (const p of b.postings) p.servedMs = START;
    world.advanceAll(START + 10 * DAY_MS);
    const removedShare = world.removals.length / before / 9;
    expect(removedShare).toBeGreaterThan(0.015);
    expect(removedShare).toBeLessThan(0.025);
    expect(
      world.removals.every((r) => r.removedMs > START && r.removedMs <= START + 10 * DAY_MS),
    ).toBe(true);
    const added = world.boards.flatMap((b) =>
      b.postings.filter((p) => !born.has(`${b.slug}/${String(p.n)}`)),
    );
    expect(added.length / before / 9).toBeGreaterThan(0.017);
    expect(added.every((p) => p.bornMs > START && p.servedMs === null)).toBe(true);
    const edited = world.boards.flatMap((b) => b.postings.filter((p) => p.rev > 0));
    expect(edited.length / before / 9).toBeGreaterThan(0.02);
    // Applying the same days again changes nothing.
    const count = world.listedCount();
    world.advanceAll(START + 10 * DAY_MS);
    expect(world.listedCount()).toBe(count);
  });

  it('finds a posting by its id and no longer after it is taken down', () => {
    const world = make(200, { emptyShare: 0, deadShare: 0, minPostings: 10 });
    const board = world.boards[0];
    const posting = board?.postings[3];
    if (board === undefined || posting === undefined) throw new Error('empty world');
    expect(world.find(board, world.externalId(board, posting.n))).toBe(posting);
    world.advanceAll(START + 400 * DAY_MS);
    const gone = world.removals.find((r) => r.board === board.index);
    expect(gone === undefined ? undefined : world.find(board, gone.externalId)).toBeUndefined();
  });
});
