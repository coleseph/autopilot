/**
 * T-922 part 2: the Experience bank on the phone, over the shared app-client rules. Every state the
 * screen definition of done lists is shown here: loading, empty, error, offline, rate limited, and
 * the write paths (verify, delete, add with the API's field issues, a fact's source).
 */
import { fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import type { ReactElement } from 'react';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { ExperienceScreen } from './ExperienceScreen';

const ID = '018f0000-0000-7000-8000-0000000000a1';
const FACT = {
  id: ID,
  itemId: ID,
  text: 'Cut the build time by 40 percent',
  metric: null,
  tools: [],
  origin: 'resume',
  verified: false,
  neverUse: false,
  isPublic: false,
  isNew: true,
  userEdited: false,
  hasSource: true,
};
const ITEM = {
  id: ID,
  kind: 'role',
  origin: 'resume',
  employer: 'Acme',
  title: 'Engineer',
  location: null,
  employmentType: null,
  start: { date: '2021-03-01', precision: 'month' },
  end: null,
  isCurrent: true,
  facts: [FACT],
};
const BANK = { items: [ITEM], otherFacts: [], projects: [], skills: [], latestImportId: null };
const EMPTY = { ...BANK, items: [] };

type Answer = { status: number; body: unknown } | 'no_response' | 'pending';
const errorOf = (code: string, details?: unknown) => ({
  error: { code, message: 'not shown', traceId: 'f'.repeat(32), ...(details ? { details } : {}) },
});

function rig(routes: Record<string, Answer>) {
  const client = new QueryClient({ now: () => 0 });
  const calls: string[] = [];
  const bodies: string[] = [];
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init?: RequestInit) => {
          const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
          calls.push(key);
          if (typeof init?.body === 'string') bodies.push(init.body);
          const a = routes[key];
          if (a === 'pending') return new Promise<Response>(() => undefined);
          if (a === undefined || a === 'no_response')
            return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve({
            ok: a.status < 400,
            status: a.status,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () => Promise.resolve(a.body),
            text: () => Promise.resolve(JSON.stringify(a.body)),
          } as Response);
        }) as unknown as typeof fetch,
      }),
  };
  const mount = (ui: ReactElement) =>
    show(
      <DataProvider client={client} transport={transport}>
        {ui}
      </DataProvider>,
    );
  return { calls, bodies, mount };
}

const GET = 'GET /v1/experience';
const ok = (body: unknown): Answer => ({ status: 200, body });
const confirmYes = () =>
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.style === 'destructive')?.onPress?.();
  });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Experience bank (T-922 part 2)', () => {
  it('shows a role with its dates, its fact, the review count and the New badge', async () => {
    await rig({ [GET]: ok(BANK) }).mount(<ExperienceScreen />);
    expect(await screen.findByText('Engineer')).toBeOnTheScreen();
    expect(screen.getByText('Acme. Mar 2021 to Present')).toBeOnTheScreen();
    expect(screen.getByText(FACT.text)).toBeOnTheScreen();
    expect(screen.getByText('1 fact needs your review.')).toBeOnTheScreen();
    expect(screen.getByText('New: please review')).toBeOnTheScreen();
  });

  it('shows the loading state while the bank is read', async () => {
    await rig({ [GET]: 'pending' }).mount(<ExperienceScreen />);
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
  });

  it('shows the empty state with its way forward', async () => {
    await rig({ [GET]: ok(EMPTY) }).mount(<ExperienceScreen />);
    expect(await screen.findByText('Your experience bank is empty')).toBeOnTheScreen();
    expect(screen.getByText('Add a role')).toBeOnTheScreen();
  });

  it('adds a project as a project, not as a job (T-844)', async () => {
    const r = rig({ [GET]: ok(EMPTY), 'POST /v1/experience/items': ok({ id: ID }) });
    await r.mount(<ExperienceScreen />);
    await screen.findByText('Your experience bank is empty');
    await fireEvent.press(screen.getByText('Add a role'));
    await fireEvent.changeText(screen.getByTestId('item-title'), 'Campus bus tracker');
    await fireEvent.press(screen.getByRole('radio', { name: 'Project' }));
    await fireEvent.press(screen.getByTestId('item-save'));
    await waitFor(() => {
      expect(r.bodies).toHaveLength(1);
    });
    expect(JSON.parse(r.bodies[0] ?? '{}')).toMatchObject({
      title: 'Campus bus tracker',
      kind: 'project',
    });
  });

  it('shows an error with its reference, and a rate-limited state in its own words', async () => {
    await rig({ [GET]: { status: 500, body: errorOf('internal') } }).mount(<ExperienceScreen />);
    expect(await screen.findByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeOnTheScreen();
  });

  it('says it is rate limited, and offline when nothing answers', async () => {
    await rig({ [GET]: { status: 429, body: errorOf('rate_limited') } }).mount(
      <ExperienceScreen />,
    );
    expect(await screen.findByText('Too many requests')).toBeOnTheScreen();
  });

  it('says it is offline when nothing answers', async () => {
    await rig({ [GET]: 'no_response' }).mount(<ExperienceScreen />);
    expect(await screen.findByText('You are offline')).toBeOnTheScreen();
  });
});

describe('Experience bank changes (T-922 part 2)', () => {
  it('verifies a fact with one PATCH and reads the bank again', async () => {
    const r = rig({
      [GET]: ok(BANK),
      [`PATCH /v1/experience/facts/${ID}`]: ok({ ...FACT, verified: true }),
    });
    await r.mount(<ExperienceScreen />);
    await userEvent.press(await screen.findByLabelText('Verify'));
    await waitFor(() => {
      expect(screen.getByTestId('experience-notice')).toBeOnTheScreen();
    });
    expect(r.bodies).toEqual([JSON.stringify({ verified: true })]);
    expect(r.calls.filter((c) => c === GET)).toHaveLength(2);
  });

  it('asks before deleting a fact, and deletes only when confirmed', async () => {
    const r = rig({
      [GET]: ok(BANK),
      [`DELETE /v1/experience/facts/${ID}`]: ok({ deleted: true }),
    });
    await r.mount(<ExperienceScreen />);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await userEvent.press((await screen.findAllByLabelText('Delete'))[0] as never);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(r.calls).not.toContain(`DELETE /v1/experience/facts/${ID}`);
    confirmYes();
    await userEvent.press(screen.getAllByLabelText('Delete')[0] as never);
    await waitFor(() => {
      expect(r.calls).toContain(`DELETE /v1/experience/facts/${ID}`);
    });
  });

  it('shows the API’s field issue beside the field when a fact is refused', async () => {
    const r = rig({
      [GET]: ok(EMPTY),
      'POST /v1/experience/facts': {
        status: 400,
        body: errorOf('invalid_request', [{ path: 'body.text', code: 'too_small' }]),
      },
    });
    await r.mount(<ExperienceScreen />);
    await userEvent.press(await screen.findByText('Add a fact'));
    await fireEvent.changeText(screen.getByTestId('fact-input'), 'x');
    await userEvent.press(screen.getByTestId('fact-save'));
    expect(
      await screen.findByText('This is too short or too small.', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('says a fact’s source has expired after 24 hours', async () => {
    await rig({
      [GET]: ok(BANK),
      [`GET /v1/experience/facts/${ID}/source`]: ok({ status: 'expired', importId: ID }),
    }).mount(<ExperienceScreen />);
    await userEvent.press(await screen.findByText('Where this came from'));
    expect(await screen.findByTestId('source-expired')).toBeOnTheScreen();
  });
});
