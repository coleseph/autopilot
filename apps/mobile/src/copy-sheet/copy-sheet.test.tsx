/**
 * T-920: the copy sheet and its hidden-answer screen. The app-client calls are replaced, as the
 * agents screen test does, so each test decides what the API answered and sees which grant the
 * resumed reveal carried.
 */
import { act, fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';
import type * as React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { fail, ok, type StepUpGrant, type Transport } from '@autopilot/app-client';
import { CopySheetView } from '@autopilot/contracts';
import { REVEAL_CLEAR_MS, type CopySheetView as Sheet } from '@autopilot/app-client/copy-sheet';
import { QueryClient } from '../data/client';
import { DataProvider } from '../data/provider';
import type { StepUp } from '../session/step-up';
import { StepUpProvider } from '../session/step-up/prompt';
import { expectAccessible, show, textOf, type HostNode } from '../ui/test-support';
import { CopySheetScreen } from './CopySheetScreen';
import { RevealFieldScreen } from './RevealFieldScreen';

const mockApi = {
  load: jest.fn<Promise<unknown>, unknown[]>(),
  reveal: jest.fn<Promise<unknown>, unknown[]>(),
};
jest.mock('@autopilot/app-client/copy-sheet', () => ({
  ...jest.requireActual<object>('@autopilot/app-client/copy-sheet'),
  loadCopySheet: (...a: unknown[]) => mockApi.load(...a),
  revealCopyField: (...a: unknown[]) => mockApi.reveal(...a),
}));

const mockCapture = { prevented: new Set<string>(), screenshot: null as null | (() => void) };
jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: (key: string) => {
    const { useEffect } = jest.requireActual<typeof React>('react');
    useEffect(() => {
      mockCapture.prevented.add(key);
      return () => {
        mockCapture.prevented.delete(key);
      };
    }, [key]);
  },
  useScreenshotListener: (fn: () => void) => {
    mockCapture.screenshot = fn;
  },
  enableAppSwitcherProtectionAsync: () => Promise.resolve(),
}));
const mockCopy = jest.fn<Promise<boolean>, [string]>(() => Promise.resolve(true));
jest.mock('../security/clipboard', () => ({ sensitiveClipboard: () => ({ copy: mockCopy }) }));

const APP = '0190f000-0000-7000-8000-000000000001';
const NAME = '0190f000-0000-7000-8000-000000000002';
const HIDDEN = '0190f000-0000-7000-8000-000000000003';
const FILE = '0190f000-0000-7000-8000-000000000004';
const MISSING = '0190f000-0000-7000-8000-000000000005';
const S3_VALUE = 'I am not a protected veteran';
const GRANT = {} as StepUpGrant;

const SHEET: Sheet = {
  applicationId: APP,
  title: 'Backend Engineer',
  company: 'Example Payments',
  postingUrl: 'https://boards.greenhouse.io/example/jobs/1',
  rows: [
    { kind: 'text', fieldId: NAME, label: 'Full name', value: 'Sam Rivera' },
    { kind: 'hidden', fieldId: HIDDEN, label: 'Veteran status', intentKey: 'veteran_status' },
    { kind: 'file', fieldId: FILE, label: 'Resume', name: 'resume.pdf' },
    { kind: 'needs_you', fieldId: MISSING, label: 'Salary expectation' },
  ],
};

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

const IDLE = { status: 'idle' } as const;
/** Asks once, as the prompt does, then runs the same action again with a grant. */
function stepUpThat(answer: 'confirm' | 'cancel'): StepUp {
  return {
    view: () => IDLE,
    subscribe: () => () => undefined,
    dismiss: () => undefined,
    screenChanged: () => undefined,
    enrollUrl: () => 'x',
    confirm: () => Promise.resolve(),
    perform: async (action: { run: (g?: StepUpGrant) => Promise<never> }) => {
      const first = await action.run();
      const asked = (first as { ok: boolean; reason?: string }).reason === 'step_up_required';
      return asked && answer === 'confirm' ? action.run(GRANT) : first;
    },
  } as unknown as StepUp;
}

const handlers = {
  onBack: jest.fn(),
  onOpenField: jest.fn(),
  onOpenToday: jest.fn(),
  openUrl: jest.fn(),
};

async function openSheet(applicationId: string | undefined = APP) {
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <CopySheetScreen applicationId={applicationId} {...handlers} />
    </DataProvider>,
  );
}

async function openReveal(
  over: { fieldId?: string; applicationId?: string; stepUp?: StepUp } = {},
) {
  await show(
    <DataProvider client={new QueryClient()} transport={transport}>
      <StepUpProvider
        stepUp={over.stepUp ?? stepUpThat('confirm')}
        screen="/p"
        openLink={() => undefined}
      >
        <RevealFieldScreen
          applicationId={over.applicationId ?? APP}
          fieldId={over.fieldId ?? HIDDEN}
          path="/p"
          onBack={handlers.onBack}
        />
      </StepUpProvider>
    </DataProvider>,
  );
}

/** The reveal call as the app sends it: first without a grant (the API wants a step-up), then with. */
function revealNeedsStepUp() {
  mockApi.reveal.mockImplementation(async (...args: unknown[]) => {
    const call = args[0] as (fn: () => Promise<number>) => Promise<unknown>;
    await call(() => Promise.resolve(1));
    return grants.at(-1) === undefined ? fail('step_up_required') : ok({ value: S3_VALUE });
  });
}

let appStateListeners: ((s: AppStateStatus) => void)[] = [];
beforeEach(() => {
  grants.length = 0;
  mockApi.load.mockReset().mockImplementation(() => Promise.resolve(ok(SHEET)));
  mockApi.reveal.mockReset();
  mockCopy.mockClear();
  for (const h of Object.values(handlers)) h.mockClear();
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appStateListeners.push(fn);
    return { remove: () => (appStateListeners = appStateListeners.filter((l) => l !== fn)) };
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const treeJson = () => textOf(screen.root as unknown as HostNode);

async function revealed() {
  revealNeedsStepUp();
  await openReveal();
  await userEvent.press(await screen.findByText('Show Veteran status'));
  await screen.findByText(S3_VALUE);
}

describe('T-920 AC 1: no S3 value until Show is tapped', () => {
  it('T-920 AC 1: the sheet response has no hidden value, and the screen holds none and reads none', async () => {
    // The raw response the API sends for a hidden row is a label and an intent key, nothing else.
    const raw = JSON.stringify(SHEET);
    expect(CopySheetView.parse(JSON.parse(raw))).toEqual(SHEET);
    expect(raw).not.toContain(S3_VALUE);
    await openSheet();
    expect(await screen.findByText('Veteran status')).toBeTruthy();
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(mockApi.reveal).not.toHaveBeenCalled();
    await userEvent.press(screen.getByText('Show Veteran status'));
    expect(handlers.onOpenField).toHaveBeenCalledWith(HIDDEN);
    expect(mockApi.reveal).not.toHaveBeenCalled();
  });

  it('T-920 AC 1: the hidden-answer screen reads nothing until Show, then asks for a step-up and resumes with its grant', async () => {
    revealNeedsStepUp();
    await openReveal();
    expect(await screen.findByText('Show Veteran status')).toBeTruthy();
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(mockApi.reveal).not.toHaveBeenCalled();
    await userEvent.press(screen.getByText('Show Veteran status'));
    expect(await screen.findByText(S3_VALUE)).toBeTruthy();
    expect(mockApi.reveal).toHaveBeenCalledTimes(2);
    expect(mockApi.reveal.mock.calls.every((c) => c[1] === APP && c[2] === HIDDEN)).toBe(true);
    expect(grants).toEqual([undefined, GRANT]);
  });

  it('T-920 AC 1: a cancelled step-up shows no value and no message', async () => {
    revealNeedsStepUp();
    await openReveal({ stepUp: stepUpThat('cancel') });
    await userEvent.press(await screen.findByText('Show Veteran status'));
    await waitFor(() => {
      expect(mockApi.reveal).toHaveBeenCalledTimes(1);
    });
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
  });

  it('T-920 AC 1: only a row of the sheet that is hidden can be asked for', async () => {
    await openReveal({ fieldId: NAME });
    expect(await screen.findByText('Page not found')).toBeTruthy();
    expect(mockApi.reveal).not.toHaveBeenCalled();
  });
});

describe('T-920 AC 2: copy, clear and capture rules apply to every S3 field', () => {
  it('T-920 AC 2: the shown value blocks capture, copies only through the one clipboard and re-masks on a screenshot', async () => {
    expect(mockCapture.prevented.size).toBe(0);
    await revealed();
    expect(mockCapture.prevented.size).toBe(1);
    await userEvent.press(screen.getByRole('button', { name: 'Copy' }));
    expect(mockCopy).toHaveBeenCalledWith(S3_VALUE);
    await act(() => mockCapture.screenshot?.());
    // The value is gone from the screen too (not only masked): the Show button is back.
    expect(screen.queryByText(S3_VALUE)).toBeNull();
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
  });

  it('T-920 AC 2: the value is dropped after two minutes and when the app leaves the foreground', async () => {
    jest.useFakeTimers();
    await revealed();
    await act(() => {
      jest.advanceTimersByTime(REVEAL_CLEAR_MS);
    });
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
    expect(screen.getByText(/hidden again after 2 minutes/u)).toBeTruthy();
  });

  it('T-920 AC 2: going to the background drops the value at once', async () => {
    await revealed();
    await act(() => {
      appStateListeners.forEach((l) => {
        l('background');
      });
    });
    expect(treeJson()).not.toContain(S3_VALUE);
  });

  it('T-920 AC 2: a text row copies through the same clipboard, which clears itself', async () => {
    await openSheet();
    await userEvent.press(await screen.findByText('Copy Full name'));
    expect(mockCopy).toHaveBeenCalledWith('Sam Rivera');
    expect(
      await screen.findByText('Copied. It clears from the clipboard in 2 minutes.'),
    ).toBeTruthy();
  });

  it('T-920 AC 2: a refused copy says so', async () => {
    mockCopy.mockResolvedValueOnce(false);
    await openSheet();
    await userEvent.press(await screen.findByText('Copy Full name'));
    expect(await screen.findByText('Could not copy.')).toBeTruthy();
  });
});

describe('T-920 AC 2: a hidden value is gone', () => {
  it('T-920 AC 2: hiding the value, or a screenshot, drops it, and showing it again asks for a new step-up', async () => {
    await revealed();
    expect(mockApi.reveal).toHaveBeenCalledTimes(2);
    await userEvent.press(screen.getByRole('button', { name: 'Hide' }));
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
    await userEvent.press(screen.getByText('Show Veteran status'));
    expect(await screen.findByText(S3_VALUE)).toBeTruthy();
    expect(mockApi.reveal).toHaveBeenCalledTimes(4);
    await act(() => mockCapture.screenshot?.());
    expect(treeJson()).not.toContain(S3_VALUE);
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
  });
});

describe('T-920 AC 3: the posting opens outside the app', () => {
  it('T-920 AC 3: the posting button hands the link to the system browser and nothing else', async () => {
    await openSheet();
    await userEvent.press(await screen.findByText('Open the job posting in your browser'));
    expect(handlers.openUrl).toHaveBeenCalledWith('https://boards.greenhouse.io/example/jobs/1');
    expect(screen.getByText('It opens in your phone’s browser, outside Autopilot.')).toBeTruthy();
  });

  it('T-920 AC 3: a link that is not http or https is not offered', async () => {
    mockApi.load.mockResolvedValue(ok({ ...SHEET, postingUrl: 'javascript:alert(1)' }));
    await openSheet();
    expect(await screen.findByText(/no link to open/u)).toBeTruthy();
    expect(screen.queryByText('Open the job posting in your browser')).toBeNull();
  });
});

describe('T-920: the sheet in each state', () => {
  it('lists every kind of row, with a count of what is ready', async () => {
    await openSheet();
    expect(await screen.findByText('Backend Engineer, Example Payments')).toBeTruthy();
    expect(screen.getByText('3 answers are ready to copy. 1 still need your answer.')).toBeTruthy();
    expect(screen.getByText('Sam Rivera')).toBeTruthy();
    expect(screen.getByText('Upload your file resume.pdf on the employer’s site.')).toBeTruthy();
    await userEvent.press(screen.getByText('Answer it on Today'));
    expect(handlers.onOpenToday).toHaveBeenCalled();
  });

  it('shows loading while the sheet is read', async () => {
    mockApi.load.mockImplementation(() => new Promise(() => undefined));
    await openSheet();
    expect(await screen.findByLabelText('Loading')).toBeTruthy();
  });

  it('shows the closed error text and a reference when the read fails, and reads again on retry', async () => {
    mockApi.load.mockResolvedValueOnce(fail('unavailable'));
    await openSheet();
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeTruthy();
    await userEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Backend Engineer, Example Payments')).toBeTruthy();
  });

  it('says to wait when the API is rate limiting', async () => {
    mockApi.load.mockResolvedValue(fail('limit_reached'));
    await openSheet();
    expect(await screen.findByText('Too many requests')).toBeTruthy();
  });

  it('shows nothing of its own when the session has ended: the gate takes over', async () => {
    mockApi.load.mockResolvedValue(fail('signed_out'));
    await openSheet();
    await waitFor(() => {
      expect(mockApi.load).toHaveBeenCalled();
    });
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(screen.queryByText('Copy sheet')).toBeNull();
  });

  it('explains an application that is not in the Manual lane', async () => {
    mockApi.load.mockResolvedValue(ok('not_manual'));
    await openSheet();
    expect(await screen.findByText(/not one you send yourself/u)).toBeTruthy();
  });

  it('answers an unknown application as not found, and an id that is not a UUID never reaches the API', async () => {
    mockApi.load.mockResolvedValue(fail('not_found'));
    await openSheet();
    expect(await screen.findByText('Page not found')).toBeTruthy();
    mockApi.load.mockClear();
    await openSheet('not-a-uuid');
    expect(screen.getAllByText('Page not found').length).toBeGreaterThan(0);
    expect(mockApi.load).not.toHaveBeenCalled();
  });

  it('has a role, a name and a state on every control', async () => {
    await openSheet();
    await screen.findByText('Show Veteran status');
    expectAccessible();
  });
});

describe('T-920: the hidden answer in each failure', () => {
  it('shows the closed text when the reveal budget is used up, and keeps the Show button', async () => {
    mockApi.reveal.mockResolvedValue(fail('limit_reached'));
    await openReveal();
    await userEvent.press(await screen.findByText('Show Veteran status'));
    expect(
      await screen.findByText('Too many changes just now. Try again in a minute.'),
    ).toBeTruthy();
    expect(screen.getByText('Show Veteran status')).toBeTruthy();
  });

  it('explains an application that is not in the Manual lane', async () => {
    mockApi.reveal.mockResolvedValue(ok('not_manual'));
    await openReveal();
    await userEvent.press(await screen.findByText('Show Veteran status'));
    expect(await screen.findByText(/not one you send yourself/u)).toBeTruthy();
  });

  it('sends one read per tap', async () => {
    mockApi.reveal.mockImplementation(() => new Promise(() => undefined));
    await openReveal();
    const button = await screen.findByText('Show Veteran status');
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(mockApi.reveal).toHaveBeenCalledTimes(1);
  });
});
