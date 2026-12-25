import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { fail, ok, type StepUpGrant, type Transport } from '@autopilot/app-client';
import type { AgentActionView } from '@autopilot/app-client/agents';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import type { StepUp } from '../session/step-up';
import { StepUpProvider } from '../session/step-up/prompt';
import { show } from '../ui/test-support';
import { AgentsScreen } from './agents-screen';
import type { AgentsPorts } from './ports';

type Fake = jest.Mock<Promise<unknown>, unknown[]>;
const mockApi: Record<'load' | 'approve' | 'reject' | 'execute', Fake> = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  approve: jest.fn<Promise<unknown>, unknown[]>(),
  reject: jest.fn<Promise<unknown>, unknown[]>(),
  execute: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/agents', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/agents'),
  loadAgentActions: (...a: unknown[]) => mockApi.load(...a),
  approveAction: (...a: unknown[]) => mockApi.approve(...a),
  rejectAction: (...a: unknown[]) => mockApi.reject(...a),
  executeAction: (...a: unknown[]) => mockApi.execute(...a),
}));

const draft = (over: Partial<AgentActionView>): AgentActionView => ({
  id: '11111111-1111-4111-8111-111111111111',
  agentType: 'outreach',
  kind: 'outreach_email',
  status: 'pending_approval',
  createdAt: '2026-12-24T10:00:00.000Z',
  expiresAt: '2099-01-01T00:00:00.000Z',
  channel: 'mailto',
  recipientName: 'Jo Lee',
  recipientEmailMasked: 'j•••@acme.com',
  subject: 'Hello from me',
  body: 'The whole text of the draft.',
  ...over,
});

const GRANT = {} as StepUpGrant;
const grants: (StepUpGrant | undefined)[] = [];
const transport: Transport = {
  kind: 'bearer',
  preflight: () => null,
  randomBytes: (n) => new Uint8Array(n).fill(3),
  options: (grant) => {
    grants.push(grant);
    return Promise.resolve({ baseUrl: 'http://api.test' });
  },
};

/** A step-up that asks once and then resumes the same action with a grant, as the prompt does. */
const IDLE = { status: 'idle' } as const;
const stepUp = {
  view: () => IDLE,
  subscribe: () => () => undefined,
  dismiss: () => undefined,
  screenChanged: () => undefined,
  enrollUrl: () => 'x',
  confirm: () => Promise.resolve(),
  perform: async (action: { run: (g?: StepUpGrant) => Promise<never> }) => {
    const first = await action.run();
    return (first as { ok: boolean; reason?: string }).reason === 'step_up_required'
      ? action.run(GRANT)
      : first;
  },
} as unknown as StepUp;

let openGate: Promise<void> | null = null;
const ports: AgentsPorts & { opened: string[]; copied: string[] } = {
  opened: [],
  copied: [],
  openUrl: (u) => {
    ports.opened.push(u);
    return openGate ?? Promise.resolve();
  },
  copy: (t) => {
    ports.copied.push(t);
    return Promise.resolve(true);
  },
};

async function open(list: AgentActionView[]) {
  mockApi.load.mockImplementation(() => Promise.resolve(ok(list)));
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <StepUpProvider stepUp={stepUp} screen="/more/agents" openLink={() => undefined}>
        <AgentsScreen ports={ports} />
      </StepUpProvider>
    </DataProvider>,
  );
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading')).toBeNull();
  });
}

beforeEach(() => {
  grants.length = 0;
  ports.opened.length = 0;
  ports.copied.length = 0;
  openGate = null;
  for (const m of Object.values(mockApi)) m.mockReset();
});

describe('T-930 AC 1: nothing is handed over without an explicit approve on this draft', () => {
  it('T-930 AC 1: shows the whole text, and approve asks for a step-up and resumes with a grant', async () => {
    mockApi.approve.mockImplementation(async (...args: unknown[]) => {
      const call = args[0] as (fn: () => Promise<number>) => Promise<unknown>;
      await call(() => Promise.resolve(1));
      return grants.at(-1) === undefined
        ? fail('step_up_required')
        : ok({ denied: null, value: true });
    });
    await open([draft({})]);
    expect(screen.getByText('The whole text of the draft.')).toBeTruthy();
    expect(screen.getByText('Hello from me')).toBeTruthy();
    expect(screen.queryByText('Get my message')).toBeNull();
    await userEvent.press(screen.getByText('Approve this draft'));
    await waitFor(() => {
      expect(mockApi.approve).toHaveBeenCalledTimes(2);
    });
    expect(grants).toEqual([undefined, GRANT]);
    expect(mockApi.load.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('T-930 AC 1: offers the hand-over only on an approved draft, and reject asks for no step-up', async () => {
    mockApi.reject.mockImplementation(() => Promise.resolve(ok({ denied: null, value: true })));
    await open([
      draft({}),
      draft({ id: '22222222-2222-4222-8222-222222222222', status: 'approved', expiresAt: null }),
      draft({ id: '33333333-3333-4333-8333-333333333333', status: 'rejected', expiresAt: null }),
    ]);
    expect(screen.getAllByText('Get my message')).toHaveLength(1);
    await userEvent.press(screen.getByText('Reject this draft'));
    await waitFor(() => {
      expect(mockApi.reject).toHaveBeenCalledTimes(1);
    });
    expect(grants.every((g) => g === undefined)).toBe(true);
  });

  it('T-930 AC 1: says why when the server refuses an approval', async () => {
    mockApi.approve.mockImplementation(() => Promise.resolve(ok({ denied: 'expired' })));
    await open([draft({})]);
    await userEvent.press(screen.getByText('Approve this draft'));
    await waitFor(() => {
      expect(screen.getByText(/expired/i)).toBeTruthy();
    });
  });
});

describe('T-930 AC 2: the app never sends a message itself', () => {
  const approved = draft({ status: 'approved', expiresAt: null });

  it('T-930 AC 2: a mailto hand-over opens the phone mail app and sends nothing', async () => {
    mockApi.execute.mockImplementation(() =>
      Promise.resolve(
        ok({ denied: null, value: { channel: 'mailto', url: 'mailto:jo@acme.com?subject=Hi' } }),
      ),
    );
    await open([approved]);
    await userEvent.press(screen.getByText('Get my message'));
    await waitFor(() => {
      expect(ports.opened).toEqual(['mailto:jo@acme.com?subject=Hi']);
    });
    expect(screen.getByText(/Nothing was sent|mail app is open/i)).toBeTruthy();
  });

  it('T-930 AC 2: a text hand-over is shown with a Copy button that uses the clipboard helper', async () => {
    mockApi.execute.mockImplementation(() =>
      Promise.resolve(
        ok({ denied: null, value: { channel: 'copy', text: 'Plain words to paste.' } }),
      ),
    );
    await open([approved]);
    await userEvent.press(screen.getByText('Get my message'));
    await waitFor(() => {
      expect(screen.getByText('Plain words to paste.')).toBeTruthy();
    });
    await userEvent.press(screen.getByText('Copy'));
    expect(ports.copied).toEqual(['Plain words to paste.']);
  });

  it('T-930 AC 2: refuses a link that is not a plain mailto link', async () => {
    mockApi.execute.mockImplementation(() =>
      Promise.resolve(
        ok({ denied: null, value: { channel: 'mailto', url: 'https://evil.test/x' } }),
      ),
    );
    await open([approved]);
    await userEvent.press(screen.getByText('Get my message'));
    await waitFor(() => {
      expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
    });
    expect(ports.opened).toEqual([]);
  });
});

describe('hand-over is single-flight (T-930 D5)', () => {
  const approved = draft({ status: 'approved', expiresAt: null });

  it('T-930 AC 2: a second tap on Get my message while the mail app is opening does nothing', async () => {
    let release: () => void = () => undefined;
    mockApi.execute.mockImplementation(() =>
      Promise.resolve(
        ok({ denied: null, value: { channel: 'mailto', url: 'mailto:jo@acme.com' } }),
      ),
    );
    openGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open([approved]);
    await userEvent.press(screen.getByText('Get my message'));
    await userEvent.press(screen.getByText('Get my message'));
    await waitFor(() => {
      expect(ports.opened).toHaveLength(1);
    });
    release();
    await waitFor(() => {
      expect(screen.getByText(/mail app is open/i)).toBeTruthy();
    });
    expect(mockApi.execute).toHaveBeenCalledTimes(1);
  });
});
