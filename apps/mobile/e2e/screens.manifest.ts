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
  {
    screen: 'interviews',
    route: '/interviews',
    scenario: 'interviews.queue',
    ready: 'interviews-ready',
  },
  {
    screen: 'interviews',
    route: '/interviews',
    scenario: 'interviews.empty',
    ready: 'interviews-empty',
  },
  {
    screen: 'interviews-prep',
    route: '/interviews/018f0007-0000-7000-8000-000000000001/prep',
    scenario: 'interviews.prep',
    ready: 'prep-ready',
  },
  { screen: 'answers', route: '/more/answers', scenario: 'answers.basic', ready: 'answers-ready' },
  { screen: 'answers', route: '/more/answers', scenario: 'answers.empty', ready: 'answers-ready' },
  {
    screen: 'self-id',
    route: '/more/answers/selfid',
    scenario: 'selfid.basic',
    ready: 'self-id-ready',
  },
  { screen: 'voice', route: '/more/answers/voice', scenario: 'voice.basic', ready: 'voice-ready' },
  { screen: 'today', route: '/today', scenario: 'today.basic', ready: 'today-ready' },
  { screen: 'today', route: '/today', scenario: 'today.empty', ready: 'today-ready' },
  {
    screen: 'copysheet',
    route: '/applications/018f0015-0000-7000-8000-000000000001/copy',
    scenario: 'copysheet.basic',
    ready: 'copysheet-ready',
  },
  {
    screen: 'copysheet-reveal',
    route:
      '/applications/018f0015-0000-7000-8000-000000000001/copy/018f0015-0000-7000-8000-000000000004',
    scenario: 'copysheet.basic',
    ready: 'reveal-ready',
  },
] as const;
