import { Alert } from 'react-native';
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { fail, ok, type Transport } from '@autopilot/app-client';
import { profilesUpdate, type Profile } from '@autopilot/contracts';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { show } from '../ui/test-support';
import { ProfileScreen } from './profile-screen';
import { PROFILE_SETTINGS_FIELDS, settingsInput, settingsForm } from './settings-input';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'update' | 'titles' | 'search', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  update: jest.fn<Promise<unknown>, unknown[]>(),
  titles: jest.fn<Promise<unknown>, unknown[]>(),
  search: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/profiles', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/profiles'),
  loadProfile: (...a: unknown[]) => mockApi.load(...a),
  updateProfile: (...a: unknown[]) => mockApi.update(...a),
  saveTitles: (...a: unknown[]) => mockApi.titles(...a),
  searchTitles: (...a: unknown[]) => mockApi.search(...a),
}));

type Listener = (event: { preventDefault: () => void; data: { action: unknown } }) => void;
const mockNav = {
  listener: null as Listener | null,
  dispatch: jest.fn<unknown, [unknown]>(),
  addListener: (_name: string, fn: Listener) => {
    mockNav.listener = fn;
    return () => {
      mockNav.listener = null;
    };
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNav }));

const T1 = '22222222-2222-4222-8222-222222222222';
const profile = (over: Partial<Profile> = {}): Profile => ({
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
  titles: [{ titleId: T1, title: 'Staff engineer', seniorityLevelId: null, priority: 0 }],
  resumeVariants: [],
  ...over,
});

const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: () => Promise.resolve({ baseUrl: 'http://api.test' }),
};

async function open(p: Profile = profile()) {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(p)));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <ProfileScreen profileId={p.id} />
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

function leave(): { prevented: boolean } {
  const seen = { prevented: false };
  mockNav.listener?.({
    preventDefault: () => {
      seen.prevented = true;
    },
    data: { action: { type: 'GO_BACK' } },
  });
  return seen;
}

beforeEach(() => {
  for (const m of Object.values(mockApi)) m.mockReset();
  mockNav.dispatch.mockReset();
  jest.restoreAllMocks();
});

describe('profile settings (T-921 D4)', () => {
  it('lists every field the update contract accepts, and no other', () => {
    const keys = Object.keys(profilesUpdate.body.shape).sort();
    expect([...PROFILE_SETTINGS_FIELDS].sort()).toEqual(keys);
  });

  it('turns text into the exact body web sends', () => {
    const form = { ...settingsForm(profile()), dailyCap: '7', fitThreshold: ' 60 ' };
    expect(settingsInput({ ...form, contactEmailOverride: '' })).toEqual({
      ok: true,
      input: {
        name: 'Backend',
        autonomy: 'manual',
        dailyCap: 7,
        weeklyCap: null,
        fitThreshold: 60,
        contactEmailOverride: null,
      },
    });
  });

  it('shows a blank field as not set', async () => {
    await open(profile({ dailyCap: null }));
    expect(screen.getByLabelText('Daily limit').props.value).toBe('');
  });

  it('a profile on auto keeps it: a rename sends no autonomy key', async () => {
    const user = userEvent.setup();
    await open(profile({ autonomy: 'auto' }));
    expect(screen.getByText(/Auto \(change it on the website\)/)).toBeTruthy();
    mockApi.update.mockResolvedValue(ok(profile({ autonomy: 'auto', name: 'Platform' })));
    await user.clear(screen.getByLabelText('Name, required'));
    await user.type(screen.getByLabelText('Name, required'), 'Platform');
    await user.press(screen.getByText('Save settings'));
    await waitFor(() => {
      expect(mockApi.update).toHaveBeenCalledTimes(1);
    });
    const sent = mockApi.update.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(sent.name).toBe('Platform');
    expect(Object.hasOwn(sent, 'autonomy')).toBe(false);
  });

  it('a link that is not a profile id never calls the API', async () => {
    await show(
      <DataProvider client={new QueryClient()} transport={transport}>
        <ProfileScreen profileId="not-an-id" />
      </DataProvider>,
    );
    expect(screen.getByText('That could not be found')).toBeTruthy();
    expect(mockApi.load).not.toHaveBeenCalled();
  });
});

describe('profile settings saves (T-921 D4, D6)', () => {
  it('T-921 AC 2: a refused save shows each message beside its field', async () => {
    const user = userEvent.setup();
    await open();
    mockApi.update.mockResolvedValue({
      ...fail('invalid'),
      issues: [{ path: 'body.dailyCap', code: 'too_big', message: 'x' }],
    });
    await user.clear(screen.getByLabelText('Daily limit'));
    await user.type(screen.getByLabelText('Daily limit'), '99');
    await user.press(screen.getByText('Save settings'));
    expect(
      await screen.findByLabelText('Daily limit', { includeHiddenElements: true }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByLabelText('Daily limit').props.accessibilityHint).toMatch(/\S/);
    });
  });

  it('T-921 AC 2: text that is not a number is refused beside its field and never sent', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(screen.getByLabelText('Weekly limit'), 'abc');
    await user.press(screen.getByText('Save settings'));
    expect(mockApi.update).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Weekly limit').props.accessibilityHint).toMatch(/\S/);
  });

  it('saves and reloads', async () => {
    const user = userEvent.setup();
    await open();
    mockApi.update.mockResolvedValue(ok(profile({ name: 'Platform' })));
    await user.clear(screen.getByLabelText('Name, required'));
    await user.type(screen.getByLabelText('Name, required'), 'Platform');
    await user.press(screen.getByText('Save settings'));
    await waitFor(() => {
      expect(mockApi.update).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.update.mock.calls[0]?.[2]).toMatchObject({ name: 'Platform' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('an archived profile cannot be changed', async () => {
    await open(profile({ archivedAt: '2026-12-02T10:00:00.000Z' }));
    expect(screen.queryByText('Save settings')).toBeNull();
    expect(screen.getByText('This profile is archived and cannot be changed.')).toBeTruthy();
  });
});

describe('leaving a changed form (T-921 D5)', () => {
  it('T-921 AC 3: a changed form asks, cancel keeps it', async () => {
    const user = userEvent.setup();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, b) => {
      b?.[0]?.onPress?.();
    });
    await open();
    await user.type(screen.getByLabelText('Name, required'), ' 2');
    expect(leave().prevented).toBe(true);
    expect(alert).toHaveBeenCalledWith(
      'Discard changes?',
      expect.any(String),
      expect.any(Array),
      expect.anything(),
    );
    await Promise.resolve();
    expect(mockNav.dispatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name, required').props.value).toBe('Backend 2');
  });

  it('T-921 AC 3: confirming leaves', async () => {
    const user = userEvent.setup();
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, b) => {
      b?.[1]?.onPress?.();
    });
    await open();
    await user.type(screen.getByLabelText('Name, required'), ' 2');
    leave();
    await waitFor(() => {
      expect(mockNav.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
    });
  });

  it('T-921 AC 3: a clean form and a just-saved form leave without asking', async () => {
    const user = userEvent.setup();
    const alert = jest.spyOn(Alert, 'alert');
    await open();
    expect(leave().prevented).toBe(false);
    mockApi.update.mockResolvedValue(ok(profile({ name: 'Backend 2' })));
    await user.type(screen.getByLabelText('Name, required'), ' 2');
    await user.press(screen.getByText('Save settings'));
    await screen.findByText('Saved.');
    expect(leave().prevented).toBe(false);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('target titles (T-921 D7)', () => {
  it('removes a title by writing the whole list', async () => {
    const user = userEvent.setup();
    await open();
    mockApi.titles.mockResolvedValue(ok(profile({ titles: [] })));
    await user.press(screen.getByLabelText('Remove Staff engineer'));
    await waitFor(() => {
      expect(mockApi.titles).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.titles.mock.calls[0]?.[2]).toEqual([]);
  });

  it('searches on submit only, then adds a result to the list', async () => {
    const user = userEvent.setup();
    await open();
    const T2 = '33333333-3333-4333-8333-333333333333';
    mockApi.search.mockResolvedValue(
      ok({
        hits: [
          {
            id: T2,
            title: 'Data engineer',
            familyId: T2,
            familyName: 'Data',
            onetCode: null,
            seniority: null,
            attribution: null,
          },
        ],
        attributions: [],
      }),
    );
    mockApi.titles.mockResolvedValue(ok(profile()));
    await user.type(screen.getByLabelText('Search job titles'), 'data');
    expect(mockApi.search).not.toHaveBeenCalled();
    await user.press(screen.getByText('Search'));
    await user.press(await screen.findByLabelText('Add Data engineer'));
    await waitFor(() => {
      expect(mockApi.titles).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.titles.mock.calls[0]?.[2]).toEqual([T1, T2]);
  });
});
