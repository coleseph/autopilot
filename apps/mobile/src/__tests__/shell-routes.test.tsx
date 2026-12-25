import { render, screen } from '@testing-library/react-native';
import { MORE_SECTIONS, NAV_SECTIONS } from '@autopilot/app-client/nav';
import More from '../app/(tabs)/more/index';
import Profiles from '../app/(tabs)/more/profiles/index';
import Jobs from '../app/(tabs)/jobs/index';
import Today from '../app/(tabs)/today/index';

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
    await render(<Today />);
    expect(screen.getByRole('header')).toHaveTextContent('Today');
    await render(<Profiles />);
    expect(screen.getAllByRole('header').at(-1)).toHaveTextContent('Profiles');
  });
});
