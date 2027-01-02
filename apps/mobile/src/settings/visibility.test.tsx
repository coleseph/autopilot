/** T-975 part 4b on the phone: Settings > Let employers find me. */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { hubPages } from './hub-screen';
import { VisibilityScreen } from './visibility-screen';

const A = '0190f000-0000-7000-8000-000000000001';
const B = '0190f000-0000-7000-8000-000000000002';
const FACTS = {
  skills: true,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};
const off = {
  status: 'off',
  chosenFacts: FACTS,
  optedInAt: null,
  expiresAt: null,
  card: null,
  heldReason: null,
  blocks: [],
};
const active = {
  ...off,
  status: 'active',
  optedInAt: '2027-01-01T00:00:00.000Z',
  expiresAt: '2027-03-02T00:00:00.000Z',
  card: {
    shown: true,
    roleFamily: 'Data engineer',
    levelBand: 'staff_plus',
    regionCode: 'US',
    skillKeys: ['sql'],
    workModes: ['remote'],
    relocationOk: null,
    activeThisMonth: null,
  },
  blocks: [{ companyId: B, name: 'Globex', source: 'added' }],
};
const sugg = {
  matches: [{ companyId: A, name: 'Acme', source: 'current_job' }],
  unmatched: ['Initech'],
};

interface Quirks {
  /** The suggestions fail while the rest works. */
  readonly suggFails?: boolean;
  /** A save is refused as changed somewhere else. */
  readonly changed?: boolean;
  /** Every read after stopping fails. */
  readonly reloadFailsAfterStop?: boolean;
}

function rig(start: unknown, fail = false, q: Quirks = {}) {
  let stopped = false;
  let state = start as Record<string, unknown>;
  const calls: { key: string; body: string | null }[] = [];
  const json = (status: number, v: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(v), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const handler = ((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    calls.push({ key, body: typeof init?.body === 'string' ? init.body : null });
    if (fail)
      return json(503, { error: { code: 'unavailable', message: 'x', traceId: '0'.repeat(32) } });
    if (q.reloadFailsAfterStop === true && stopped && key.startsWith('GET '))
      return json(503, { error: { code: 'unavailable', message: 'x', traceId: '0'.repeat(32) } });
    if (key === 'GET /v1/visibility/block-suggestions')
      return q.suggFails === true
        ? json(503, { error: { code: 'unavailable', message: 'x', traceId: '0'.repeat(32) } })
        : json(200, sugg);
    if (key === 'PUT /v1/visibility' && q.changed === true)
      return json(409, {
        error: {
          code: 'conflict',
          message: 'x',
          traceId: '0'.repeat(32),
          details: [{ path: 'seen', code: 'changed_elsewhere' }],
        },
      });
    if (key === 'PUT /v1/visibility') {
      const b = JSON.parse(init?.body as string) as { chosenFacts: unknown; blocks: unknown };
      state = { ...active, chosenFacts: b.chosenFacts, blocks: b.blocks };
    } else if (key === 'POST /v1/visibility/withdraw') {
      state = { ...off, status: 'withdrawn' };
      stopped = true;
    }
    return json(200, state);
  }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: handler }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const wrap = (children: ReactNode) => (
    <DataProvider client={new QueryClient()} transport={transport}>
      {children}
    </DataProvider>
  );
  return { calls, wrap };
}
const sent = (r: ReturnType<typeof rig>, key: string) => r.calls.find((c) => c.key === key);

describe('T-975 part 4b: let employers find me on the phone', () => {
  it('lists the page in the settings hub', () => {
    expect(hubPages().map((p) => p.href)).toContain('/settings/visibility');
  });

  it('starts off, suggests companies to block, and waits for the warning to be read', async () => {
    const r = rig(off);
    await show(r.wrap(<VisibilityScreen />));
    expect(await screen.findByText('Off. No employer can find you.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Acme' })).toBeTruthy();
    expect(screen.getByText(/We could not match these employers.*Initech/u)).toBeTruthy();
    const on = screen.getByRole('button', { name: 'Turn on for 60 days' });
    await fireEvent.press(on);
    expect(sent(r, 'PUT /v1/visibility')).toBeUndefined();
  });

  it('turns on with the chosen facts, the suggested blocks and the acknowledged warning', async () => {
    const r = rig(off);
    await show(r.wrap(<VisibilityScreen />));
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Region' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'I have read this' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Turn on for 60 days' }));
    await waitFor(() => {
      expect(sent(r, 'PUT /v1/visibility')).toBeTruthy();
    });
    expect(JSON.parse(sent(r, 'PUT /v1/visibility')?.body ?? '{}')).toEqual({
      chosenFacts: { ...FACTS, region: true },
      blocks: [{ companyId: A, source: 'current_job' }],
      warningAcknowledged: true,
      seen: { status: 'off', blockedCompanyIds: [] },
    });
    expect(await screen.findByText(/Employers can find your anonymous card/u)).toBeTruthy();
  });

  it('shows the card as employers see it, and stops with no confirmation step', async () => {
    const r = rig(active);
    await show(r.wrap(<VisibilityScreen />));
    expect(await screen.findByText('staff plus Data engineer, US, remote')).toBeTruthy();
    expect(screen.getByText('Skills: sql')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Globex' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Stop and remove my card' }));
    await waitFor(() => {
      expect(sent(r, 'POST /v1/visibility/withdraw')).toBeTruthy();
    });
    expect(await screen.findByText('Off. Your card was removed when you stopped.')).toBeTruthy();
  });

  it('renews for another 60 days', async () => {
    const r = rig(active);
    await show(r.wrap(<VisibilityScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Renew for 60 days' }));
    await waitFor(() => {
      expect(sent(r, 'POST /v1/visibility/renew')).toBeTruthy();
    });
  });

  it('says so when the page cannot load', async () => {
    const r = rig(off, true);
    await show(r.wrap(<VisibilityScreen />));
    expect(await screen.findByText('We could not load this page')).toBeTruthy();
  });
});

describe('T-975 part 4b: a stale screen and failing reads', () => {
  it('T-975 V1: a save refused because visibility changed elsewhere says so and reloads', async () => {
    const r = rig(active, false, { changed: true });
    await show(r.wrap(<VisibilityScreen />));
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'I have read this' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/changed somewhere else, so nothing was saved/u)).toBeTruthy();
    expect(JSON.parse(sent(r, 'PUT /v1/visibility')?.body ?? '{}')).toMatchObject({
      seen: { status: 'active', blockedCompanyIds: [B] },
    });
  });

  it('T-975 V2: status, renew and stop stay usable when only the suggestions fail', async () => {
    const r = rig(active, false, { suggFails: true });
    await show(r.wrap(<VisibilityScreen />));
    expect(await screen.findByText(/Employers can find your anonymous card/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop and remove my card' })).toBeTruthy();
    expect(screen.getByText('We could not load the companies to hide your card from')).toBeTruthy();
  });

  it('T-975 V2: after stopping, the answer stays on screen even if the reload fails', async () => {
    const r = rig(active, false, { reloadFailsAfterStop: true });
    await show(r.wrap(<VisibilityScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Stop and remove my card' }));
    expect(await screen.findByText('Off. Your card was removed when you stopped.')).toBeTruthy();
    expect(screen.queryByText(/Employers can find your anonymous card/u)).toBeNull();
  });
});
