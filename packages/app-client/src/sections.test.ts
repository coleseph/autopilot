import { describe, expect, it } from 'vitest';
import { addContact, loadContacts, markContactSuppressed } from './contacts/index.js';
import { decideInsight, loadInsights } from './insights/index.js';
import { acceptMatch, loadFeed, loadProfiles, reportJob, skipMatch } from './jobs/index.js';
import {
  cancelDeletion,
  downloadExport,
  loadData,
  requestDeletion,
  requestExport,
} from './privacy/index.js';
import { run } from './run.js';
import type { Call } from './call.js';
import { createFakeApi } from './testing/index.js';
import type { Transport } from './transport.js';

const ID = '018f0000-0000-7000-8000-0000000000a1';

function setup() {
  const api = createFakeApi();
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: api.fetch }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const call: Call = (fn) => run(transport, fn);
  return { api, call };
}

describe('Insights through a Call (T-904 part 2)', () => {
  it('loads the list and decides one insight', async () => {
    const { api, call } = setup();
    expect(await loadInsights(call)).toMatchObject({ ok: true, value: { minSample: 5 } });
    expect(await decideInsight(call, ID, 'accept')).toEqual({ ok: true, value: true });
    expect(await decideInsight(call, ID, 'dismiss')).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'GET /v1/insights',
      `POST /v1/insights/${ID}/accept`,
      `POST /v1/insights/${ID}/dismiss`,
    ]);
  });
});

describe('Jobs through a Call (T-904 part 2)', () => {
  it('loads profiles and the feed, with the held count', async () => {
    const { api, call } = setup();
    expect(await loadProfiles(call)).toEqual({ ok: true, value: [] });
    expect(await loadFeed(call, ID)).toEqual({
      ok: true,
      value: { items: [], remaining: { day: 3, week: 9 }, heldCount: 1 },
    });
    expect(api.seen).toEqual(['GET /v1/profiles', `GET /v1/profiles/${ID}/queue`]);
  });

  it('accepts, skips and reports a match or posting', async () => {
    const { api, call } = setup();
    expect(await acceptMatch(call, ID)).toMatchObject({ ok: true });
    expect(await skipMatch(call, ID, 'not_interested')).toMatchObject({ ok: true });
    expect(await reportJob(call, ID, 'scam', undefined)).toMatchObject({ ok: true });
    expect(await reportJob(call, ID, 'scam', 'closed last week')).toMatchObject({ ok: true });
    expect(api.seen).toEqual([
      `POST /v1/queue/${ID}/accept`,
      `POST /v1/queue/${ID}/skip`,
      `POST /v1/jobs/${ID}/report`,
      `POST /v1/jobs/${ID}/report`,
    ]);
    expect(api.bodies.at(-1)).toContain('closed last week');
    expect(api.bodies.at(-2)).not.toContain('note');
  });
});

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

describe('Contacts through a Call (T-905)', () => {
  it('lists, adds with and without a role, and marks suppressed', async () => {
    const { api, call } = setup();
    expect(await loadContacts(call)).toEqual({ ok: true, value: [] });
    expect(await addContact(call, { name: 'A', email: 'a@example.com' })).toEqual({
      ok: true,
      value: 'added',
    });
    expect(await addContact(call, { name: 'A', email: 'a@example.com', roleTitle: 'CTO' })).toEqual(
      {
        ok: true,
        value: 'added',
      },
    );
    expect(await markContactSuppressed(call, ID)).toEqual({ ok: true, value: true });
    expect(api.bodies[0]).not.toContain('roleTitle');
    expect(api.bodies[1]).toContain('"roleTitle":"CTO"');
    expect(api.seen).toEqual([
      'GET /v1/contacts',
      'POST /v1/contacts',
      'POST /v1/contacts',
      'POST /v1/contacts/suppress',
    ]);
  });
});
