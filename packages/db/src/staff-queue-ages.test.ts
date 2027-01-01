import { describe, expect, it } from 'vitest';
import { overdueKinds } from './staff-queue-ages.js';

describe('staff queue ages (T-860)', () => {
  it('T-860 AC 3: a kind with an item past its promised time is overdue, one that waits within it is not', () => {
    expect(
      overdueKinds([
        { kind: 'outbox_dead', waiting: 2, oldestSeconds: 25 * 3600 },
        { kind: 'board_unconfirmed', waiting: 1, oldestSeconds: 3600 },
      ]),
    ).toEqual(['outbox_dead']);
    expect(overdueKinds([{ kind: 'outbox_dead', waiting: 0, oldestSeconds: 99 * 3600 }])).toEqual(
      [],
    );
  });
});
