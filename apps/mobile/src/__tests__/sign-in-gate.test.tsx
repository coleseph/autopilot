import { render, screen } from '@testing-library/react-native';
import Index from '../app/index';
import * as ready from '../session/ready';

describe('sign-in gate (T-910 section 10)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stays false while the native vault and device key are pending (T-911)', () => {
    expect(ready.NATIVE_ADAPTERS_PENDING).toEqual(['vault', 'deviceKey']);
    expect(ready.isSessionReady()).toBe(false);
  });

  it('shows no sign-in button until the session is ready', async () => {
    await render(<Index />);
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('shows the sign-in button once it is', async () => {
    jest.spyOn(ready, 'isSessionReady').mockReturnValue(true);
    await render(<Index />);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });
});
