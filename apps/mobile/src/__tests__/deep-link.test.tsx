import { act } from '@testing-library/react-native';
import { router } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import { safeRoute } from '../shell/routes';

describe('deep links and back (T-912 AC 4)', () => {
  it('T-912 AC 4: back from a deep-linked More section returns to the More list', async () => {
    await renderRouter('./src/app', { initialUrl: '/more/settings' });
    expect(screen).toHavePathname('/more/settings');
    await act(() => {
      router.back();
    });
    expect(screen).toHavePathname('/more');
  });

  it('T-912 AC 4: a deep link to a tab opens that tab, and an unknown push lands on Today', async () => {
    await renderRouter('./src/app', { initialUrl: '/jobs' });
    expect(screen).toHavePathname('/jobs');
    await act(() => {
      router.push(safeRoute('/not/a/route'));
    });
    expect(screen).toHavePathname('/today');
  });
});
