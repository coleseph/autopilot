import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { ok, type Transport } from '@autopilot/app-client';
import { profilesOverridesPut } from '@autopilot/contracts';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { show } from '../ui/test-support';
import { AnswersScreen } from './answers-screen';
import { OVERRIDE_FIELDS, OVERRIDE_MAX, overrideInput } from './override-input';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'put' | 'del', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  put: jest.fn<Promise<unknown>, unknown[]>(),
  del: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/profiles', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/profiles'),
  loadResolved: (...a: unknown[]) => mockApi.load(...a),
  putOverride: (...a: unknown[]) => mockApi.put(...a),
  deleteOverride: (...a: unknown[]) => mockApi.del(...a),
}));
jest.mock('expo-router', () => ({
  useNavigation: () => ({ addListener: () => () => undefined, dispatch: () => undefined }),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const resolved = (kind2 = 'account') => ({
  settings: { autonomy: 'manual', dailyCap: 5, weeklyCap: 20, fitThreshold: 60 },
  allowance: { day: 5, week: 20 },
  intents: [
    { key: 'salary_expectation', rule: 'profile_overridable', kind: kind2 },
    { key: 'work_authorization', rule: 'account_only', kind: 'account' },
  ],
  ignoredOverrides: [],
});

const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: () => Promise.resolve({ baseUrl: 'http://api.test' }),
};

async function open(kind = 'account') {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(resolved(kind))));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <AnswersScreen profileId={ID} />
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

beforeEach(() => {
  for (const m of Object.values(mockApi)) m.mockReset();
});

describe('answers for this profile (T-921 D9)', () => {
  it('T-921 AC 1: the form has every field the override contract accepts', () => {
    expect([...OVERRIDE_FIELDS].sort()).toEqual(
      Object.keys(profilesOverridesPut.body.shape).sort(),
    );
  });

  it('lists only the questions a profile may answer differently', async () => {
    await open();
    expect(screen.getByText('Salary expectation')).toBeTruthy();
    expect(screen.queryByText('Work authorization')).toBeNull();
    expect(screen.getByText('Uses your account answer.')).toBeTruthy();
  });
});

describe('answers for this profile saves (T-921 D9)', () => {
  it('refuses an empty answer beside its field and sends nothing', async () => {
    const user = userEvent.setup();
    await open();
    await user.type(screen.getByLabelText('Answer for Salary expectation'), '   ');
    await user.press(screen.getByLabelText('Save answer: Salary expectation'));
    expect(mockApi.put).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Answer for Salary expectation').props.accessibilityHint).toMatch(
      /\S/,
    );
  });

  it('saves the answer as typed and empties the box, which is never filled again', async () => {
    const user = userEvent.setup();
    await open();
    mockApi.put.mockResolvedValue(ok({ intentKey: 'salary_expectation', confirmedAt: 'x' }));
    await user.type(screen.getByLabelText('Answer for Salary expectation'), 'Open to discuss');
    await user.press(screen.getByLabelText('Save answer: Salary expectation'));
    await waitFor(() => {
      expect(mockApi.put).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.put.mock.calls[0]?.slice(1)).toEqual([
      ID,
      'salary_expectation',
      'Open to discuss',
    ]);
    expect(await screen.findByText('Answer saved for this profile.')).toBeTruthy();
    expect(screen.getByLabelText('Answer for Salary expectation').props.value).toBe('');
  });

  it('offers Clear only where the profile has its own answer', async () => {
    await open();
    expect(screen.queryByLabelText('Clear answer: Salary expectation')).toBeNull();
  });

  it('clears an override', async () => {
    const user = userEvent.setup();
    await open('profile_override');
    mockApi.del.mockResolvedValue(ok({ deleted: true }));
    await user.press(screen.getByLabelText('Clear answer: Salary expectation'));
    await waitFor(() => {
      expect(mockApi.del).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/Answer cleared/)).toBeTruthy();
  });

  it('keeps the answer within the contract limit', () => {
    expect(OVERRIDE_MAX).toBe(4000);
    expect(overrideInput('x')).toEqual({ ok: true, value: 'x' });
  });

  it('a link that is not a profile id never calls the API', async () => {
    await show(
      <DataProvider client={new QueryClient()} transport={transport}>
        <AnswersScreen profileId="nope" />
      </DataProvider>,
    );
    expect(screen.getByText('That could not be found')).toBeTruthy();
    expect(mockApi.load).not.toHaveBeenCalled();
  });
});
