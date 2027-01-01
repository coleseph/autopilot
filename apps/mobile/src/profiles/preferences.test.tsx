import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { ok, type Transport } from '@autopilot/app-client';
import { preferencesPut, type Preferences } from '@autopilot/contracts';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { show } from '../ui/test-support';
import { PreferencesScreen } from './preferences-screen';
import { PREFERENCE_FIELDS, preferencesForm, preferencesInput, toggled } from './preferences-input';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'save', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  save: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/profiles', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/profiles'),
  loadPreferences: (...a: unknown[]) => mockApi.load(...a),
  savePreferences: (...a: unknown[]) => mockApi.save(...a),
}));
jest.mock('expo-router', () => ({
  useNavigation: () => ({ addListener: () => () => undefined, dispatch: () => undefined }),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const prefs = (over: Partial<Preferences> = {}): Preferences => ({
  profileId: ID,
  compFloor: 150000,
  compTarget: null,
  compCurrency: 'USD',
  compBasis: 'base',
  locations: [
    {
      text: 'Austin, TX',
      kind: 'city',
      city: 'Austin',
      region: 'TX',
      country: 'US',
      resolved: true,
      radiusMiles: 25,
    },
  ],
  workModes: ['remote'],
  workTypes: [],
  relocationOk: null,
  careerStage: null,
  graduation: null,
  companySizes: [],
  industries: ['Fintech'],
  excludedCompanies: [{ id: '33333333-3333-4333-8333-333333333333', name: 'Acme' }],
  unresolvedCompanyNames: ['Globex'],
  visaSponsorshipNeeded: null,
  startDate: null,
  ...over,
});

const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: () => Promise.resolve({ baseUrl: 'http://api.test' }),
};

async function open(p: Preferences = prefs()) {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(p)));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <PreferencesScreen profileId={ID} />
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

beforeEach(() => {
  for (const m of Object.values(mockApi)) m.mockReset();
});

describe('job preferences (T-921 D8)', () => {
  it('T-921 AC 1: the form has every field the preferences contract accepts', () => {
    // The contract's excludedCompanyIds is replaced by names, as on web.
    const keys = Object.keys(preferencesPut.body.shape).filter((k) => k !== 'excludedCompanyIds');
    expect([...PREFERENCE_FIELDS].sort()).toEqual(keys.sort());
  });

  it('shows what is saved, one place per line with its radius', async () => {
    await open();
    expect(screen.getByLabelText('Pay floor').props.value).toBe('150000');
    expect(screen.getByLabelText('Locations').props.value).toBe('Austin, TX | 25');
    expect(screen.getByLabelText('Companies to skip').props.value).toBe('Acme\nGlobex');
  });

  it('builds the same body web builds from the same text', () => {
    const form = {
      ...preferencesForm(prefs()),
      compTarget: '$180,000',
      relocationOk: 'yes',
      careerStage: 'student',
      graduation: '2027-05',
    };
    const built = preferencesInput(form);
    expect(built.ok).toBe(true);
    expect(built.ok ? built.input : null).toMatchObject({
      compFloor: 150000,
      compTarget: 180000,
      relocationOk: true,
      careerStage: 'student',
      graduation: '2027-05',
      workModes: ['remote'],
      locations: [{ text: 'Austin, TX', radiusMiles: 25 }],
      excludedCompanyNames: ['Acme', 'Globex'],
      startDate: null,
    });
  });
});

describe('job preferences saves (T-921 D8)', () => {
  it('refuses a pay that is not a number beside its field and sends nothing', async () => {
    const user = userEvent.setup();
    await open();
    await user.clear(screen.getByLabelText('Pay floor'));
    await user.type(screen.getByLabelText('Pay floor'), 'lots');
    await user.press(screen.getByText('Save preferences'));
    expect(mockApi.save).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Pay floor').props.accessibilityHint).toMatch(/\S/);
  });

  it('saves the whole set with the choices made', async () => {
    const user = userEvent.setup();
    await open();
    mockApi.save.mockResolvedValue(ok(prefs()));
    await user.press(screen.getByLabelText('Hybrid'));
    await user.press(screen.getByLabelText('Contract'));
    await user.press(screen.getByLabelText('51-200 people'));
    await user.press(screen.getByText('Save preferences'));
    await waitFor(() => {
      expect(mockApi.save).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.save.mock.calls[0]?.[2]).toMatchObject({
      workModes: ['remote', 'hybrid'],
      workTypes: ['contract'],
      companySizes: ['51-200'],
      compFloor: 150000,
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('a link that is not a profile id never calls the API', async () => {
    await show(
      <DataProvider client={new QueryClient()} transport={transport}>
        <PreferencesScreen profileId="nope" />
      </DataProvider>,
    );
    expect(screen.getByText('That could not be found')).toBeTruthy();
    expect(mockApi.load).not.toHaveBeenCalled();
  });

  it('toggled keeps the order of the choices', () => {
    expect(toggled('remote', ['remote', 'hybrid', 'onsite'], 'onsite', true)).toBe('remote,onsite');
    expect(toggled('remote,onsite', ['remote', 'hybrid', 'onsite'], 'remote', false)).toBe(
      'onsite',
    );
  });
});
