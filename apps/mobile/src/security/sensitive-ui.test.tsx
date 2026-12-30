import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type * as React from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { PrivacyCover } from './privacy-cover';
import { keyboardTypeFor, SENSITIVE_INPUT_PROPS, SensitiveInput } from './sensitive-input';
import { MASK, REMASK_MS, SensitiveValue } from './sensitive-value';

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
jest.mock('./clipboard', () => ({ sensitiveClipboard: () => ({ copy: mockCopy }) }));

let appStateListeners: ((s: AppStateStatus) => void)[] = [];
beforeEach(() => {
  appStateListeners = [];
  mockCopy.mockClear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appStateListeners.push(fn);
    return { remove: () => (appStateListeners = appStateListeners.filter((l) => l !== fn)) };
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
const appGoes = (s: AppStateStatus) =>
  act(() => {
    appStateListeners.forEach((l) => {
      l(s);
    });
  });

const SSN = '123-45-6789';

describe('SensitiveValue (T-911 R5, R6, R7)', () => {
  it('is masked until revealed, and blocks capture while mounted', async () => {
    const view = await render(<SensitiveValue label="SSN" value={SSN} level="S3" />);
    expect(screen.queryByText(SSN)).toBeNull();
    expect(screen.getByText(MASK)).toBeTruthy();
    expect(mockCapture.prevented.size).toBe(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByText(SSN)).toBeTruthy();
    await view.unmount();
    expect(mockCapture.prevented.size).toBe(0);
  });

  it('masks again 2 minutes after the reveal with no interaction', async () => {
    jest.useFakeTimers();
    await render(<SensitiveValue label="SSN" value={SSN} level="S3" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    await act(() => {
      jest.advanceTimersByTime(REMASK_MS - 1);
    });
    expect(screen.getByText(SSN)).toBeTruthy();
    await act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.queryByText(SSN)).toBeNull();
  });

  it.each<AppStateStatus>(['background', 'inactive'])('masks at once on %s', async (state) => {
    await render(<SensitiveValue label="SSN" value={SSN} level="S3" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    await appGoes(state);
    expect(screen.queryByText(SSN)).toBeNull();
  });

  it('T-920 AC 2: starts shown when the screen asked for it, with the same capture block and re-mask', async () => {
    await render(<SensitiveValue label="SSN" value={SSN} level="S3" startRevealed />);
    expect(screen.getByText(SSN)).toBeTruthy();
    expect(mockCapture.prevented.size).toBe(1);
    await act(() => mockCapture.screenshot?.());
    expect(screen.queryByText(SSN)).toBeNull();
  });

  it('masks again on a screenshot and says why', async () => {
    await render(<SensitiveValue label="SSN" value={SSN} level="S3" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    await act(() => mockCapture.screenshot?.());
    expect(screen.queryByText(SSN)).toBeNull();
    expect(screen.getByText(/Screenshot taken/)).toBeTruthy();
  });

  it('offers Copy for S3 only while revealed', async () => {
    await render(<SensitiveValue label="SSN" value={SSN} level="S3" copyable />);
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Copy' }));
    expect(mockCopy).toHaveBeenCalledWith(SSN);
  });

  it('offers Copy for S2 while masked, and none when not copyable', async () => {
    const view = await render(<SensitiveValue label="Answer" value="x" level="S2" copyable />);
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    await view.unmount();
    await render(<SensitiveValue label="Answer" value="x" level="S2" />);
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });
});

describe('SensitiveValue for a value just asked for (T-923)', () => {
  it('can start revealed, and tells the screen each time it hides again (T-923)', async () => {
    jest.useFakeTimers();
    const onHide = jest.fn();
    await render(
      <SensitiveValue label="SSN" value={SSN} level="S3" startRevealed onHide={onHide} />,
    );
    expect(screen.getByText(SSN)).toBeTruthy();
    expect(onHide).not.toHaveBeenCalled();
    await act(() => {
      jest.advanceTimersByTime(REMASK_MS);
    });
    expect(screen.queryByText(SSN)).toBeNull();
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('reports a hide on background and on a tap of Hide (T-923)', async () => {
    const onHide = jest.fn();
    await render(
      <SensitiveValue label="SSN" value={SSN} level="S3" startRevealed onHide={onHide} />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Hide' }));
    expect(onHide).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Reveal' }));
    await appGoes('background');
    expect(onHide).toHaveBeenCalledTimes(2);
  });
});

describe('SensitiveInput (T-911 R11)', () => {
  it('keeps keyboard learning and autofill off, even against a cast prop', async () => {
    const sneaky = { autoCorrect: true, autoComplete: 'name' } as object;
    await render(<SensitiveInput testID="in" {...sneaky} />);
    const props = screen.getByTestId('in', { includeHiddenElements: true }).props as Record<
      string,
      unknown
    >;
    for (const [k, v] of Object.entries(SENSITIVE_INPUT_PROPS)) expect(props[k]).toBe(v);
  });
});

describe('SensitiveInput keyboard on Android (T-911 R11)', () => {
  it('uses a visible-password keyboard for single-line fields, so the IME learns nothing', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(keyboardTypeFor({})).toBe('visible-password');
    expect(keyboardTypeFor({ keyboardType: 'email-address' })).toBe('visible-password');
    expect(keyboardTypeFor({ multiline: true })).toBe('default');
  });

  it('keeps the caller keyboard on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    expect(keyboardTypeFor({ keyboardType: 'number-pad' })).toBe('number-pad');
    expect(keyboardTypeFor({})).toBe('default');
  });
});

describe('PrivacyCover (T-911 R4)', () => {
  it('covers the app whenever it is not active', async () => {
    await render(<PrivacyCover>{null}</PrivacyCover>);
    const cover = () => screen.queryByTestId('privacy-cover', { includeHiddenElements: true });
    await appGoes('active');
    expect(cover()).toBeNull();
    await appGoes('inactive');
    expect(cover()).not.toBeNull();
    await appGoes('background');
    expect(cover()).not.toBeNull();
    await appGoes('active');
    expect(cover()).toBeNull();
  });
});
