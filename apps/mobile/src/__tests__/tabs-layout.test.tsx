import { render } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { MOBILE_TAB_SLUGS, NAV_SECTIONS } from '@autopilot/app-client/nav';
import TabsLayout from '../app/(tabs)/_layout';

const mockScreens: { name: string; title: string | undefined }[] = [];

jest.mock('expo-router', () => {
  const Tabs = ({ children }: { children: ReactNode }) => children;
  Tabs.Screen = ({ name, options }: { name: string; options?: { title?: string } }) => {
    mockScreens.push({ name, title: options?.title });
    return null;
  };
  return { Tabs };
});

describe('tab bar (T-912 part 1)', () => {
  it('renders the tab sections of the shared list, in order, then More', async () => {
    mockScreens.length = 0;
    await render(<TabsLayout />);
    expect(mockScreens.map((s) => s.name)).toEqual([
      ...MOBILE_TAB_SLUGS.map((slug) => `${slug}/index`),
      'more',
    ]);
    expect(mockScreens.map((s) => s.title)).toEqual([
      ...MOBILE_TAB_SLUGS.map((slug) => NAV_SECTIONS.find((s) => s.slug === slug)?.label),
      'More',
    ]);
  });
});
