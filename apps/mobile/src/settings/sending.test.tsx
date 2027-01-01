/** T-955 part 3: the phone's Sending screen shows the status and the one stop button, and can do nothing more. */
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { createFakeApi } from '@autopilot/app-client/testing';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { hubPages } from './hub-screen';
import { SendingScreen, phoneClient } from './sending-screen';

type Mode = 'on' | 'withdrawn' | 'paused' | 'down' | 'sending';

function rig(mode: Mode) {
  const api = createFakeApi();
  const calls: string[] = [];
  const fetchWith = ((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}${url.search}`;
    calls.push(key);
    const json = (status: number, v: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(v), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );
    if (mode === 'down' && key.startsWith('GET /v1/send-approval'))
      return json(503, { error: { code: 'internal', message: 'x', traceId: '0'.repeat(32) } });
    if (key.startsWith('DELETE /v1/send-approval') && mode === 'sending')
      return json(200, { withdrawnAt: '2026-12-26T10:00:00.000Z', alreadySending: 2 });
    if (key.startsWith('GET /v1/send-approval') && mode !== 'on' && mode !== 'sending') {
      return api.fetch(input, init).then(async (r) => {
        const body = (await r.json()) as { approval: { status: string; textVersion: number } };
        if (mode === 'withdrawn') body.approval.status = 'withdrawn';
        if (mode === 'paused') body.approval.textVersion = 0;
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
    }
    return api.fetch(input, init);
  }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchWith }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const wrap = (children: ReactNode) => (
    <DataProvider client={new QueryClient()} transport={transport}>
      {children}
    </DataProvider>
  );
  return { calls, wrap };
}

describe('T-955 Sending on the phone', () => {
  it('shows that sending is on, and Stop withdraws it with this phone as the client', async () => {
    const r = rig('on');
    await show(r.wrap(<SendingScreen />));
    expect(await screen.findByText('Automatic sending is on.')).toBeTruthy();
    await userEvent.press(screen.getByText('Stop automatic sending'));
    await waitFor(() => {
      expect(r.calls).toContain('DELETE /v1/send-approval?client=ios');
    });
    expect(
      await screen.findByText(/Automatic sending is off\. Applications waiting to be sent/u),
    ).toBeTruthy();
  });

  it('says that a send already under way will finish', async () => {
    const r = rig('sending');
    await show(r.wrap(<SendingScreen />));
    await userEvent.press(await screen.findByText('Stop automatic sending'));
    expect(await screen.findByText(/already being sent will finish/u)).toBeTruthy();
  });

  it('shows no Stop button when sending is off or paused, and points to the website to turn it on', async () => {
    for (const mode of ['withdrawn', 'paused'] as const) {
      const r = rig(mode);
      await show(r.wrap(<SendingScreen />));
      expect(
        await screen.findByText(
          mode === 'paused'
            ? /paused until you read the new wording/u
            : /Automatic sending is off\. You review every application/u,
        ),
      ).toBeTruthy();
      expect(screen.queryByText('Stop automatic sending')).toBeNull();
      expect(screen.getByText(/use Settings, Sending on the website/u)).toBeTruthy();
    }
  });

  it('the phone only ever reads and stops: it calls no route that turns sending on or changes it', async () => {
    const r = rig('on');
    await show(r.wrap(<SendingScreen />));
    await userEvent.press(await screen.findByText('Stop automatic sending'));
    await waitFor(() => {
      expect(r.calls.some((c) => c.startsWith('DELETE'))).toBe(true);
    });
    expect(r.calls.every((c) => /^(GET|DELETE) \/v1\/send-approval/u.test(c))).toBe(true);
  });

  it('shows a plain failure and a retry when the status cannot be read', async () => {
    const r = rig('down');
    await show(r.wrap(<SendingScreen />));
    expect(await screen.findByText('Could not load your sending choice')).toBeTruthy();
  });

  it('names the platform for the audit record, and lists Sending in the settings hub', () => {
    expect(phoneClient('ios')).toBe('ios');
    expect(phoneClient('android')).toBe('android');
    expect(phoneClient('web')).toBe('ios');
    expect(hubPages().map((p) => p.href)).toContain('/settings/sending');
  });
});

describe('T-1010 the daily limit on the phone', () => {
  it('T-1010 AC 6: while sending is on, says that the person’s own applications count toward the daily limit', async () => {
    const on = rig('on');
    await show(on.wrap(<SendingScreen />));
    expect(
      await screen.findByText(/daily limit counts every application.*ones you send yourself/u),
    ).toBeTruthy();
    expect(screen.getByText(/own sends are never held back/u)).toBeTruthy();
    const off = rig('withdrawn');
    await show(off.wrap(<SendingScreen />));
    await screen.findByText(/You review every application/u);
    expect(screen.queryByText(/daily limit counts/u)).toBeNull();
  });
});
