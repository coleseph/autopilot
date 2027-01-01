/** T-998 on the phone: Settings > Current employer asks who the person works for and saves the answers. */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import type { Outcome, StepUpGrant, Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import type { StepUp, StepUpAction } from '../session/step-up/controller';
import { StepUpContext } from '../session/step-up/prompt';
import { show } from '../ui/test-support';
import { EmployerScreen } from './employer-screen';
import { hubPages } from './hub-screen';

type Row = { name: string; answer: 'never' | 'usual' | 'left'; matchedCompany?: string | null };

function rig(start: { answered: boolean; none: boolean; employers: Row[] }) {
  let state = start;
  const calls: { key: string; body: string | null; grant: boolean }[] = [];
  const json = (status: number, v: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(v), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const handler = (grant: boolean) =>
    ((input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${init?.method ?? 'GET'} ${url.pathname}`;
      calls.push({ key, body: typeof init?.body === 'string' ? init.body : null, grant });
      if (key === 'PATCH /v1/current-employer' || key === 'PUT /v1/current-employer') {
        const body = JSON.parse(init?.body as string) as { none: boolean; employers: Row[] };
        const loosens = state.employers.some(
          (o) =>
            o.answer === 'never' &&
            body.employers.some((n) => n.name === o.name && n.answer !== 'never'),
        );
        if (key.startsWith('PATCH') && loosens)
          return json(409, { error: { code: 'conflict', message: 'x', traceId: '0'.repeat(32) } });
        state = { answered: true, none: body.none, employers: body.employers };
      }
      return json(200, state);
    }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: (g?: StepUpGrant) =>
      Promise.resolve({ baseUrl: 'https://api.test', fetch: handler(g !== undefined) }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const GRANT = Object.freeze({}) as StepUpGrant;
  const stepUp: StepUp = {
    view: () => ({ status: 'idle' }),
    subscribe: () => () => {},
    enrollUrl: () => 'https://app.test/settings/security',
    perform: async <T,>(action: StepUpAction<T>): Promise<Outcome<T>> => action.run(GRANT),
    confirm: () => Promise.resolve(),
    dismiss: () => {},
    screenChanged: () => {},
  };
  const wrap = (children: ReactNode) => (
    <DataProvider client={new QueryClient()} transport={transport}>
      <StepUpContext.Provider value={stepUp}>{children}</StepUpContext.Provider>
    </DataProvider>
  );
  return { calls, wrap };
}

const put = (r: ReturnType<typeof rig>, method: string) =>
  r.calls.find((c) => c.key === `${method} /v1/current-employer`);

describe('T-998: current employer on the phone', () => {
  it('lists the page in the settings hub', () => {
    expect(hubPages().map((p) => p.href)).toContain('/settings/employer');
  });

  it('T-998 AC 2: before an answer the screen asks who the person works for and says sending stays off', async () => {
    const r = rig({ answered: false, none: false, employers: [] });
    await show(r.wrap(<EmployerScreen />));
    expect(await screen.findByText('Who do you work for now?')).toBeTruthy();
    expect(screen.getByText(/Automatic sending stays off until you do/u)).toBeTruthy();
  });

  it('T-998 AC 7: adding an employer saves it from this phone, with no name in the address', async () => {
    const r = rig({ answered: false, none: false, employers: [] });
    await show(r.wrap(<EmployerScreen />));
    await fireEvent.changeText(await screen.findByTestId('employer-name'), ' Acme ');
    await fireEvent.press(await screen.findByRole('button', { name: 'Add: Never apply there' }));
    await waitFor(() => {
      expect(put(r, 'PATCH')).toBeTruthy();
    });
    expect(JSON.parse(put(r, 'PATCH')?.body ?? '{}')).toEqual({
      none: false,
      employers: [{ name: 'Acme', answer: 'never' }],
      client: 'ios',
    });
    expect(await screen.findByText('Acme')).toBeTruthy();
  });

  it('shows the company an answer was matched to', async () => {
    const r = rig({
      answered: true,
      none: false,
      employers: [{ name: 'Acme, Inc.', answer: 'never', matchedCompany: 'Acme' }],
    });
    await show(r.wrap(<EmployerScreen />));
    expect(await screen.findByText('We will hold jobs at Acme too.')).toBeTruthy();
  });
});

describe('T-998: current employer answers on the phone', () => {
  it('saying there is no employer now is an answer', async () => {
    const r = rig({ answered: false, none: false, employers: [] });
    await show(r.wrap(<EmployerScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'I have no employer now' }));
    expect(await screen.findByText('You told us you have no employer now.')).toBeTruthy();
    expect(JSON.parse(put(r, 'PATCH')?.body ?? '{}')).toMatchObject({ none: true, employers: [] });
  });

  it('allowing an employer that was excluded goes through the step-up route', async () => {
    const r = rig({ answered: true, none: false, employers: [{ name: 'Acme', answer: 'never' }] });
    await show(r.wrap(<EmployerScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Apply there as usual' }));
    await waitFor(() => {
      expect(put(r, 'PUT')?.grant).toBe(true);
    });
    expect((JSON.parse(put(r, 'PUT')?.body ?? '{}') as { employers: Row[] }).employers).toEqual([
      { name: 'Acme', answer: 'usual' },
    ]);
  });

  it('tightening an answer needs no step-up', async () => {
    const r = rig({ answered: true, none: false, employers: [{ name: 'Acme', answer: 'usual' }] });
    await show(r.wrap(<EmployerScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Never apply there' }));
    await waitFor(() => {
      expect(put(r, 'PATCH')).toBeTruthy();
    });
    expect(put(r, 'PUT')).toBeUndefined();
  });
});
