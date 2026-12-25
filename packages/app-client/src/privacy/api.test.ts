import { describe, expect, it } from 'vitest';
import {
  cancelDeletion,
  downloadExport,
  loadData,
  requestDeletion,
  requestExport,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Privacy through a Call (T-905)', () => {
  it('loads the data page: deletion status and the latest export', async () => {
    const { api, call } = setup();
    expect(await loadData(call)).toMatchObject({
      ok: true,
      value: { deletion: { status: 'scheduled' }, export: { status: 'ready' } },
    });
    expect(api.seen.sort()).toEqual(['GET /v1/privacy/deletion', 'GET /v1/privacy/exports/latest']);
  });

  it('requests and downloads an export, and requests and cancels deletion', async () => {
    const { api, call } = setup();
    expect(await requestExport(call)).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(await downloadExport(call, ID)).toEqual({
      ok: true,
      value: 'https://bucket.s3.amazonaws.com/x',
    });
    expect(await requestDeletion(call)).toMatchObject({ ok: true, value: { status: 'scheduled' } });
    expect(await cancelDeletion(call)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(api.seen).toEqual([
      'POST /v1/privacy/exports',
      `POST /v1/privacy/exports/${ID}/download`,
      'POST /v1/privacy/deletion',
      'DELETE /v1/privacy/deletion',
    ]);
    expect(api.bodies).toContain(JSON.stringify({ confirm: 'DELETE' }));
  });
});
