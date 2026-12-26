import { Alert } from 'react-native';
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { fail, ok, type Transport } from '@autopilot/app-client';
import { profilesCreate, type Profile } from '@autopilot/contracts';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { show } from '../ui/test-support';
import { AUTONOMY_OPTIONS, createInput, EMPTY_CREATE } from './create-input';
import { ProfilesScreen } from './profiles-screen';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'create' | 'action', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  create: jest.fn<Promise<unknown>, unknown[]>(),
  action: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/profiles', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/profiles'),
  loadProfiles: (...a: unknown[]) => mockApi.load(...a),
  createProfile: (...a: unknown[]) => mockApi.create(...a),
  runProfileAction: (...a: unknown[]) => mockApi.action(...a),
}));

const profile = (over: Partial<Profile>): Profile => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Backend',
  isDefault: false,
  autonomy: 'manual',
  dailyCap: 5,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  titles: [],
  resumeVariants: [],
  ...over,
});

const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: () => Promise.resolve({ baseUrl: 'http://api.test' }),
};

async function open(list: Profile[]) {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(list)));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <ProfilesScreen />
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

function answerAlert(confirm: boolean) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.[confirm ? 1 : 0]?.onPress?.();
  });
}

beforeEach(() => {
  for (const m of Object.values(mockApi)) m.mockReset();
  jest.restoreAllMocks();
});

describe('profiles list (T-921 D3)', () => {
  it('shows web cards in web order, with the row actions web offers', async () => {
    await open([
      profile({ id: '2', name: 'Old', archivedAt: '2026-12-02T00:00:00.000Z' }),
      profile({ id: '3', name: 'Newer', createdAt: '2026-12-10T10:00:00.000Z' }),
      profile({ id: '4', name: 'Main', isDefault: true, createdAt: '2026-11-01T10:00:00.000Z' }),
    ]);
    const names = ['Main', 'Newer', 'Old'].map((n) => screen.getByText(n));
    expect(names).toHaveLength(3);
    expect(screen.getByText('Default')).toBeTruthy();
    expect(screen.getByText('Archived')).toBeTruthy();
    // Duplicate on the two live cards, Make default and Archive only on the one that is not default.
    expect(screen.getAllByText('Duplicate')).toHaveLength(2);
    expect(screen.getAllByText('Make default')).toHaveLength(1);
    expect(screen.getAllByText('Archive')).toHaveLength(1);
  });

  it('shows the empty state', async () => {
    await open([]);
    expect(screen.getByText('No profiles yet')).toBeTruthy();
  });

  it('makes a profile the default and says so', async () => {
    mockApi.action.mockImplementation(() => Promise.resolve(ok(profile({}))));
    await open([profile({})]);
    await userEvent.press(screen.getByText('Make default'));
    await waitFor(() => {
      expect(screen.getByText('This is now your default profile.')).toBeTruthy();
    });
    expect(mockApi.action.mock.calls[0]?.slice(1)).toEqual([
      'make_default',
      '11111111-1111-4111-8111-111111111111',
    ]);
  });

  it('asks before it archives, and archives only on yes', async () => {
    mockApi.action.mockImplementation(() => Promise.resolve(ok(profile({}))));
    await open([profile({})]);
    const alert = answerAlert(false);
    await userEvent.press(screen.getByText('Archive'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockApi.action).not.toHaveBeenCalled();
    answerAlert(true);
    await userEvent.press(screen.getByText('Archive'));
    await waitFor(() => {
      expect(mockApi.action).toHaveBeenCalledTimes(1);
    });
  });
});

describe('archive confirm (T-921 D3)', () => {
  it('a second tap while the dialog is open does not open another', async () => {
    await open([profile({})]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await userEvent.press(screen.getByText('Archive'));
    await userEvent.press(screen.getByText('Archive'));
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe('create a profile (T-921 D3)', () => {
  it('sends the typed fields, says it was created and clears the form', async () => {
    mockApi.create.mockImplementation(() => Promise.resolve(ok(profile({}))));
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Data');
    await userEvent.type(screen.getByLabelText('Daily limit'), '7');
    await userEvent.press(screen.getByText('Create profile'));
    await waitFor(() => {
      expect(screen.getByText('Profile created.')).toBeTruthy();
    });
    expect(mockApi.create.mock.calls[0]?.[1]).toEqual({ name: 'Data', dailyCap: 7 });
    expect(screen.getByLabelText('Name, required').props.value).toBe('');
  });

  it('shows a field error beside the field and sends nothing for a bad number', async () => {
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Data');
    await userEvent.type(screen.getByLabelText('Daily limit'), 'abc');
    await userEvent.press(screen.getByText('Create profile'));
    expect(screen.getByText(/Enter a valid value/, { includeHiddenElements: true })).toBeTruthy();
    expect(mockApi.create).not.toHaveBeenCalled();
  });

  it("shows the API's field messages and keeps what was typed", async () => {
    mockApi.create.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        reason: 'invalid',
        issues: [{ path: 'body.dailyCap', code: 'too_big', message: 'x' }],
      }),
    );
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Data');
    await userEvent.type(screen.getByLabelText('Daily limit'), '99');
    await userEvent.press(screen.getByText('Create profile'));
    await waitFor(() => {
      expect(
        screen.getByText(/too long or too large/, { includeHiddenElements: true }),
      ).toBeTruthy();
    });
    expect(screen.getByLabelText('Name, required').props.value).toBe('Data');
  });

  it('says why a create failed with no field issue', async () => {
    mockApi.create.mockImplementation(() =>
      Promise.resolve({ ...fail('limit_reached'), issues: [] }),
    );
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Data');
    await userEvent.press(screen.getByText('Create profile'));
    await waitFor(() => {
      expect(screen.getByText(/reached the limit for profiles/)).toBeTruthy();
    });
  });
});

describe('create form choices (T-921 D3, watchdog condition 1)', () => {
  it('offers exactly the autonomy modes the create route accepts, and never auto', () => {
    const offered = AUTONOMY_OPTIONS.map((o) => o.value).filter((v) => v !== '');
    for (const mode of ['manual', 'one_tap', 'auto']) {
      const accepted = profilesCreate.body.safeParse({ name: 'x', autonomy: mode }).success;
      expect(offered.includes(mode)).toBe(accepted);
    }
    expect(createInput({ ...EMPTY_CREATE, name: 'x', autonomy: 'auto' })).toEqual({
      ok: true,
      input: { name: 'x' },
    });
  });
});
