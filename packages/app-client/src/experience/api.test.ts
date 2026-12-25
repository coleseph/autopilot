import { describe, expect, it } from 'vitest';
import {
  createFact,
  createItem,
  deleteFact,
  deleteItem,
  loadBank,
  loadFactSource,
  loadImport,
  patchFact,
  patchItem,
  startImport,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

const CLOCK = { now: () => 0, sleep: () => Promise.resolve() };

describe('Experience through a Call (T-905)', () => {
  it('loads the bank and a fact source', async () => {
    const { api, call } = setup();
    expect(await loadBank(call)).toMatchObject({ ok: true, value: { latestImportId: ID } });
    expect(await loadFactSource(call, ID)).toMatchObject({
      ok: true,
      value: { status: 'available', quote: 'cut the build time' },
    });
    expect(api.seen).toEqual(['GET /v1/experience', `GET /v1/experience/facts/${ID}/source`]);
  });

  it('edits facts and roles', async () => {
    const { api, call } = setup();
    expect(await patchFact(call, ID, { verified: true })).toMatchObject({ ok: true });
    expect(await createFact(call, null, 'Led a team of four')).toMatchObject({ ok: true });
    expect(await deleteFact(call, ID)).toMatchObject({ ok: true });
    expect(await createItem(call, { title: 'Engineer' })).toMatchObject({ ok: true });
    expect(await patchItem(call, ID, { isCurrent: false })).toMatchObject({ ok: true });
    expect(await deleteItem(call, ID)).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      `PATCH /v1/experience/facts/${ID}`,
      'POST /v1/experience/facts',
      `DELETE /v1/experience/facts/${ID}`,
      'POST /v1/experience/items',
      `PATCH /v1/experience/items/${ID}`,
      `DELETE /v1/experience/items/${ID}`,
    ]);
    expect(api.bodies[1]).toBe(JSON.stringify({ itemId: null, text: 'Led a team of four' }));
  });

  it('uploads a resume with the caller’s PUT, waits for the scan and starts the import', async () => {
    const { api, call } = setup();
    const puts: string[] = [];
    const out = await startImport(
      call,
      { filename: 'cv.pdf', contentType: 'application/pdf', sizeBytes: 3 },
      {
        put: (t) => {
          puts.push(t.uploadUrl);
          return Promise.resolve(true);
        },
        clock: CLOCK,
      },
    );
    expect(out).toEqual({ ok: true, value: { status: 'started', importId: ID } });
    expect(puts).toEqual(['https://store.test/put']);
    expect(api.seen).toEqual([
      'POST /v1/files/uploads',
      `POST /v1/files/${ID}/complete`,
      `GET /v1/files/${ID}`,
      'POST /v1/experience/imports',
    ]);
    expect(await loadImport(call, ID)).toMatchObject({ ok: true, value: { status: 'review' } });
  });

  it('does not start an import when the store refuses the bytes', async () => {
    const { api, call } = setup();
    const out = await startImport(
      call,
      { filename: 'cv.pdf', contentType: 'application/pdf', sizeBytes: 3 },
      { put: () => Promise.resolve(false), clock: CLOCK },
    );
    expect(out).toEqual({ ok: false, reason: 'unavailable' });
    expect(api.seen).toEqual(['POST /v1/files/uploads']);
  });
});
