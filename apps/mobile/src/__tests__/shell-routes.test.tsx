import { render, screen } from '@testing-library/react-native';
import { MORE_SECTIONS, NAV_SECTIONS } from '@autopilot/app-client/nav';
import More from '../app/(tabs)/more/index';
import Profiles from '../app/(tabs)/more/profiles/index';
import Jobs from '../app/(tabs)/jobs/index';
import Today from '../app/(tabs)/today/index';
import { AppData } from '../shell/app-data';
import { show } from '../ui/test-support';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);

describe('shell routes (T-912 part 1)', () => {
  it('T-912 AC 1: the More tab lists every section that has no tab, as links', async () => {
    await render(<More />);
    for (const s of MORE_SECTIONS) {
      expect(screen.getByRole('link', { name: s.label })).toBeTruthy();
    }
  });

  it('shows a section its title and the empty state web uses', async () => {
    await render(<Jobs />);
    expect(screen.getByRole('header')).toHaveTextContent('Jobs');
    const jobs = NAV_SECTIONS.find((s) => s.slug === 'jobs');
    expect(screen.getByText(jobs?.emptyTitle ?? '')).toBeTruthy();
  });

  it('serves Today and a More section from their own folders', async () => {
    // Today reads through the root's data layer too (T-920: the route is bare).
    await show(
      <AppData source={{ kind: 'none' }} screen="/today" openLink={jest.fn()} randomBytes={bytes}>
        <Today />
      </AppData>,
    );
    expect(screen.getByRole('header', { name: 'Today' })).toBeTruthy();
    // Profiles reads through the root's data layer (T-912 part 4); with no session it sends nothing.
    await render(
      <AppData
        source={{ kind: 'none' }}
        screen="/more/profiles"
        openLink={jest.fn()}
        randomBytes={bytes}
      >
        <Profiles />
      </AppData>,
    );
    expect(screen.getByRole('header', { name: 'Profiles' })).toBeTruthy();
  });
});
