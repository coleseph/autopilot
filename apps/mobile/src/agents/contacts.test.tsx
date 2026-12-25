import { Alert } from 'react-native';
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { fail, ok, type Transport } from '@autopilot/app-client';
import type { ContactView } from '@autopilot/app-client/contacts';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import { show } from '../ui/test-support';
import { ContactsScreen } from './contacts-screen';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'add' | 'mark', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  add: jest.fn<Promise<unknown>, unknown[]>(),
  mark: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/contacts', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/contacts'),
  loadContacts: (...a: unknown[]) => mockApi.load(...a),
  addContact: (...a: unknown[]) => mockApi.add(...a),
  markContactSuppressed: (...a: unknown[]) => mockApi.mark(...a),
}));

const contact = (over: Partial<ContactView>): ContactView => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Jo Lee',
  roleTitle: 'Recruiter',
  roleBucket: 'recruiter',
  source: 'user',
  sourceUrl: null,
  jobId: null,
  email: 'jo@acme.com',
  hasEmail: true,
  suppressed: false,
  ...over,
});

const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: () => Promise.resolve({ baseUrl: 'http://api.test' }),
};

async function open(list: ContactView[]) {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(list)));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <ContactsScreen />
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

/** Answers the system "are you sure" alert with its confirm button. */
function answerAlert(confirm: boolean) {
  return jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.[confirm ? 1 : 0]?.onPress?.();
  });
}

beforeEach(() => {
  for (const m of Object.values(mockApi)) m.mockReset();
  jest.restoreAllMocks();
});

describe('contacts list and add (T-930 D9)', () => {
  it('shows each contact with web words, and none when there are none', async () => {
    await open([contact({}), contact({ id: '2', name: 'Al', suppressed: true, email: null })]);
    expect(screen.getByText('Jo Lee, Recruiter')).toBeTruthy();
    expect(screen.getByText('Do not contact')).toBeTruthy();
    expect(screen.getByText(/No public email address found/)).toBeTruthy();
    expect(screen.getAllByText('They asked not to be contacted')).toHaveLength(1);
  });

  it('shows the empty state', async () => {
    await open([]);
    expect(screen.getByText('No contacts yet')).toBeTruthy();
  });

  it('adds a contact and says what happened', async () => {
    mockApi.add.mockImplementation(() => Promise.resolve(ok('added')));
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Pat');
    await userEvent.type(screen.getByLabelText('Email address, required'), 'pat@acme.com');
    await userEvent.press(screen.getByText('Add contact'));
    await waitFor(() => {
      expect(screen.getByText('Contact added.')).toBeTruthy();
    });
    expect(screen.getByLabelText('Name, required').props.value).toBe('');
    expect(mockApi.add.mock.calls[0]?.[1]).toEqual({
      name: 'Pat',
      email: 'pat@acme.com',
      roleTitle: '',
    });
  });

  it('says so when the add is refused', async () => {
    mockApi.add.mockImplementation(() => Promise.resolve(fail('invalid')));
    await open([]);
    await userEvent.type(screen.getByLabelText('Name, required'), 'Pat');
    await userEvent.type(screen.getByLabelText('Email address, required'), 'nope');
    await userEvent.press(screen.getByText('Add contact'));
    await waitFor(() => {
      expect(screen.getByText(/Check the name and email address/)).toBeTruthy();
    });
    expect(screen.getByLabelText('Name, required').props.value).toBe('Pat');
  });
});

describe('mark do-not-contact (T-930 D9)', () => {
  it('asks once, and marks only after the person confirms', async () => {
    mockApi.mark.mockImplementation(() => Promise.resolve(ok(true)));
    await open([contact({})]);
    const alert = answerAlert(false);
    await userEvent.press(screen.getByText('They asked not to be contacted'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockApi.mark).not.toHaveBeenCalled();
    answerAlert(true);
    await userEvent.press(screen.getByText('They asked not to be contacted'));
    await waitFor(() => {
      expect(mockApi.mark).toHaveBeenCalledTimes(1);
    });
    expect(mockApi.mark.mock.calls[0]?.[1]).toBe('11111111-1111-4111-8111-111111111111');
    await waitFor(() => {
      expect(screen.getByText(/Nobody will be able to contact this address/)).toBeTruthy();
    });
  });
});
