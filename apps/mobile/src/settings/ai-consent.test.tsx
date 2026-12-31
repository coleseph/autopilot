/** T-924 on the phone: Settings > Privacy and AI shows the choice and the disclosure, and records an answer. */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Transport } from '@autopilot/app-client';
import { currentDisclosure } from '@autopilot/contracts';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { AiConsentScreen } from './ai-consent-screen';
import { hubPages } from './hub-screen';

type Answer = 'granted' | 'declined' | null;

function rig(start: Answer, opts: { stale?: boolean } = {}) {
  let answer: Answer = start;
  const calls: { key: string; body: string | null }[] = [];
  const view = () => ({
    version: 1,
    disclosure: currentDisclosure(),
    answer,
    answeredVersion: answer === null ? null : 1,
    answeredAt: answer === null ? null : '2026-12-31T00:00:00.000Z',
  });
  const json = (status: number, v: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(v), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const fetchFake = ((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}${url.search}`;
    calls.push({ key, body: typeof init?.body === 'string' ? init.body : null });
    if (key.startsWith('PUT /v1/ai-consent')) {
      if (opts.stale === true)
        return json(409, { error: { code: 'conflict', message: 'x', traceId: '0'.repeat(32) } });
      answer = (JSON.parse(init?.body as string) as { answer: Answer }).answer;
      return json(200, view());
    }
    if (key.startsWith('DELETE /v1/ai-consent')) {
      answer = 'declined';
      return json(200, { ...view(), stopped: ['Drafts'] });
    }
    return json(200, view());
  }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchFake }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const wrap = (children: ReactNode) => (
    <DataProvider client={new QueryClient()} transport={transport}>
      {children}
    </DataProvider>
  );
  return { calls, wrap };
}

describe('T-924: AI consent on the phone', () => {
  it('lists the page in the settings hub', () => {
    expect(hubPages().map((p) => p.href)).toContain('/settings/privacy');
  });

  it('shows what is sent and never sent, with Allow AI and Not now as equal choices', async () => {
    const r = rig(null);
    await show(r.wrap(<AiConsentScreen />));
    expect(await screen.findByText(/You have not answered yet/u)).toBeTruthy();
    expect(screen.getByText('What may be sent')).toBeTruthy();
    expect(screen.getByText('What is never sent')).toBeTruthy();
    for (const t of currentDisclosure().neverSent) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow AI' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn AI off' })).toBeNull();
  });

  it('T-924 AC 4: allowing AI records the answer, the version shown and this phone as the client', async () => {
    const r = rig(null);
    await show(r.wrap(<AiConsentScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Allow AI' }));
    expect(await screen.findByText(/AI is on\. Drafts, matching/u)).toBeTruthy();
    const put = r.calls.find((c) => c.key === 'PUT /v1/ai-consent');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ answer: 'granted', version: 1, client: 'ios' });
    expect(await screen.findByRole('button', { name: 'Turn AI off' })).toBeTruthy();
  });

  it('Not now is an answer too, and the choices stay so the person can change their mind', async () => {
    const r = rig(null);
    await show(r.wrap(<AiConsentScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Not now' }));
    expect(await screen.findByText(/AI is off\. Everything that does not need it/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow AI' })).toBeTruthy();
  });

  it('T-924 AC 3: turning AI off says what stops and what was deleted', async () => {
    const r = rig('granted');
    await show(r.wrap(<AiConsentScreen />));
    expect(await screen.findByText(/deletes your profile embeddings/u)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Turn AI off' }));
    await waitFor(() => {
      expect(r.calls.map((c) => c.key)).toContain('DELETE /v1/ai-consent?client=ios');
    });
    expect(await screen.findByText(/We deleted your profile embeddings/u)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Allow AI' })).toBeTruthy();
  });

  it('a disclosure that changed while the screen was open is refused, not assumed', async () => {
    const r = rig(null, { stale: true });
    await show(r.wrap(<AiConsentScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Allow AI' }));
    expect(
      await screen.findByText(/The AI details changed while this page was open/u),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn AI off' })).toBeNull();
  });
});
