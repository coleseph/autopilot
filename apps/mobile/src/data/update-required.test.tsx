/** T-914: a 426 anywhere puts the whole app behind the update page. */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import { UpdateRequiredScreen } from '../shell/update-required-screen';
import { readStoreUrl } from '../config/runtime';
import { observeCall } from './observed-call';
import {
  markUpdateRequired,
  resetUpdateRequiredForTests,
  useUpdateRequired,
} from './update-required';

afterEach(() => {
  resetUpdateRequiredForTests();
});

function transportAnswering(status: number): Transport {
  return {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => new Uint8Array(n).fill(7),
    options: () =>
      Promise.resolve({
        baseUrl: 'https://api.example.test',
        fetch: () => Promise.resolve(new Response('{}', { status })),
        getAuth: () => ({}),
      }),
  };
}

describe('update required (T-914)', () => {
  it('T-914: a watched call that gets a 426 sets the flag; any other status does not', async () => {
    const hook = await renderHook(() => useUpdateRequired());
    expect(hook.result.current).toBe(false);
    const fine = observeCall(transportAnswering(200));
    await fine.call((o) => (o.fetch ?? fetch)('https://api.example.test/x'));
    expect(hook.result.current).toBe(false);
    const old = observeCall(transportAnswering(426));
    await old.call((o) => (o.fetch ?? fetch)('https://api.example.test/x'));
    expect(hook.result.current).toBe(true);
    await act(() => {
      markUpdateRequired();
      return Promise.resolve();
    });
    expect(hook.result.current).toBe(true);
  });

  it('T-914: the page says what happened and opens only the store link', async () => {
    const open = jest.fn();
    await render(
      <UpdateRequiredScreen storeUrl="https://apps.example.test/autopilot" openLink={open} />,
    );
    expect(screen.getByText('Update needed')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Open the store'));
    expect(open).toHaveBeenCalledWith('https://apps.example.test/autopilot');
  });

  it('T-914: a build with no store link shows the words alone, and only https links count', async () => {
    await render(<UpdateRequiredScreen storeUrl={null} openLink={jest.fn()} />);
    expect(screen.queryByLabelText('Open the store')).toBeNull();
    expect(readStoreUrl({ storeUrl: 'https://apps.example.test/a' })).toBe(
      'https://apps.example.test/a',
    );
    expect(readStoreUrl({ storeUrl: 'http://apps.example.test/a' })).toBeNull();
    expect(readStoreUrl({ storeUrl: 'javascript:alert(1)' })).toBeNull();
    expect(readStoreUrl({ storeUrl: 'https://u:p@apps.example.test/a' })).toBeNull();
    expect(readStoreUrl({})).toBeNull();
  });
});
