import { render, screen } from '@testing-library/react-native';
import { MORE_SECTIONS, NAV_SECTIONS } from '@autopilot/app-client/nav';
import More from '../app/(tabs)/more/index';
import Agents from '../app/(tabs)/more/agents/index';
import Jobs from '../app/(tabs)/jobs/index';
import Today from '../app/(tabs)/today/index';
import { makeApi, page, renderWithData } from '../today/rig';

// The Today route is a real screen now (T-916): it needs the data layer and a router.
jest.mock('expo-router', () => ({
  ...jest.requireActual<object>('expo-router'),
  useRouter: () => ({ push: jest.fn() }),
}));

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
    const { api, transport } = makeApi();
    api.answer('GET /v1/needs-you', page([]));
    api.answer('GET /v1/applications', page([]));
    api.answer('GET /v1/insights', {
      minSample: 5,
      totals: { submitted: 0, resolved: 0, positive: 0, pending: 0 },
      items: [],
    });
    await renderWithData(<Today />, api, transport);
    expect(await screen.findByText('Nothing needs you right now')).toBeTruthy();
    expect(screen.getAllByRole('header')[0]).toHaveTextContent('Today');
    await render(<Agents />);
    expect(screen.getAllByRole('header').at(-1)).toHaveTextContent('Agents');
  });
});
