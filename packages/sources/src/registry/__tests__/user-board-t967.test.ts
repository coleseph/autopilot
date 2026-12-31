/** T-967 D3: a board the organisation does not own is refused before the registry is touched. */
import { describe, expect, it } from 'vitest';
import type { BoardInput, RegistryStore } from '../types.js';
import { addUserBoard } from '../user-board.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';

class Store implements RegistryStore {
  rows = 0;
  upsertBoards(inputs: readonly BoardInput[]) {
    this.rows += inputs.length;
    return Promise.resolve({ created: inputs.length, existing: 0 });
  }
  countAddedBy() {
    return Promise.resolve(0);
  }
  addUserBoard() {
    this.rows += 1;
    return Promise.resolve({ created: true, confirmed: false });
  }
}

function deps(store: Store) {
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport: fakeTransport(() => ({ status: 404, body: '' })),
    resolve: tableResolver({}),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  return { ...rt, store };
}

describe('T-967 D3 board authorisation', () => {
  it('T-967 D3: a refused link adds no board row and a permitted one does', async () => {
    const store = new Store();
    const url = 'https://boards.greenhouse.io/rivalco';
    const refused = await addUserBoard(
      { ...deps(store), authorize: () => Promise.resolve(false) },
      { userId: 'u', url },
    );
    expect(refused).toEqual({ status: 'rejected', reason: 'not_your_domain' });
    expect(store.rows).toBe(0);
    const ok = await addUserBoard(
      { ...deps(store), authorize: () => Promise.resolve(true) },
      { userId: 'u', url },
    );
    expect(ok.status).toBe('added');
    expect(store.rows).toBe(1);
  });
});
