/**
 * The screens to photograph for layer L3 (T-908 section 5). Plain data, no imports: the runner in
 * tools/mobile-test/screens validates it with Zod before it opens a browser.
 *
 * - `screen`   file-name stem for the PNGs
 * - `route`    the expo-router path to open
 * - `scenario` the fake API scenario to seed (tools/mobile-test/fixtures)
 * - `ready`    a `testID` the screen renders once its data has loaded; the runner waits for it,
 *              never for a timeout
 */
export const SCREENS = [
  { screen: 'home', route: '/', scenario: 'insights.empty', ready: 'home-title' },
  {
    screen: 'insights',
    route: '/more/insights',
    scenario: 'insights.basic',
    ready: 'insights-ready',
  },
  {
    screen: 'insights',
    route: '/more/insights',
    scenario: 'insights.history',
    ready: 'insights-ready',
  },
  {
    screen: 'insights',
    route: '/more/insights',
    scenario: 'insights.empty',
    ready: 'insights-ready',
  },
  {
    screen: 'insights',
    route: '/more/insights',
    scenario: 'insights.unavailable',
    ready: 'insights-failed',
  },
  {
    screen: 'experience',
    route: '/more/experience',
    scenario: 'experience.basic',
    ready: 'experience-ready',
  },
  {
    screen: 'experience-empty',
    route: '/more/experience',
    scenario: 'experience.empty',
    ready: 'experience-ready',
  },
  { screen: 'inbox', route: '/more/inbox', scenario: 'inbox.connected', ready: 'inbox-ready' },
  { screen: 'inbox', route: '/more/inbox', scenario: 'inbox.not_connected', ready: 'inbox-ready' },
] as const;
