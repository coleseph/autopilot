/**
 * T-916: every place Today sends the person is a screen the app has, by `MOBILE_SCREENS` (the list a
 * route file must be named in), so a link to a screen that does not exist yet fails here and not on a phone.
 */
import { fireEvent, screen } from '@testing-library/react-native';
import { SECTION_CAP } from '@autopilot/app-client/today';
import { MOBILE_SCREENS } from '@autopilot/contracts';
import { TodayScreen } from './TodayScreen';
import {
  application,
  fieldItem,
  insights,
  makeApi,
  page,
  renderWithData,
  topInsight,
  type Api,
} from './rig';

const opened: string[] = [];

async function mount(setup: (api: Api) => void) {
  const { api, transport } = makeApi();
  api.answer('GET /v1/needs-you', page([]));
  api.answer('GET /v1/applications', page([]));
  api.answer('GET /v1/insights', insights);
  setup(api);
  await renderWithData(
    <TodayScreen
      open={(href) => {
        opened.push(href);
      }}
      now={() => new Date('2026-12-19T12:00:00.000Z')}
    />,
    api,
    transport,
  );
}

/** The URL path of a screen id: route groups vanish and `index` is its folder (`(tabs)/more/index` is `/more`). */
const pathOf = (screen: string): string[] =>
  screen
    .replace(/\([a-z]+\)\//gu, '')
    .replace(/(?:^|\/)index$/u, '')
    .split('/')
    .filter(Boolean);

/** True when `href` is the path of a screen in MOBILE_SCREENS; a `[param]` segment matches any one segment. */
function routeExists(href: string): boolean {
  const parts = href.split('/').filter(Boolean);
  return MOBILE_SCREENS.filter((s) => s !== 'none').some((screen) => {
    const r = pathOf(screen);
    return (
      r.length === parts.length &&
      r.every((seg, i) => /^\[[^\]]+\]$/u.test(seg) || seg === parts[i])
    );
  });
}

describe('Today: where taps lead', () => {
  it('every target Today opens is a route the app has', async () => {
    await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1, { sensitive: true })]));
      a.answer(
        'GET /v1/applications',
        page([
          application(1, 'awaiting_review', '2026-12-18T00:00:00.000Z'),
          application(2, 'interview_requested', '2026-12-10T00:00:00.000Z'),
          application(3, 'submitted', '2026-11-20T00:00:00.000Z'),
          // More one-tap rows than a section shows, so "See all applications" appears.
          ...Array.from({ length: SECTION_CAP }, (_, i) =>
            application(10 + i, 'awaiting_review', '2026-12-19T00:00:00.000Z'),
          ),
        ]),
      );
      a.answer('GET /v1/insights', {
        ...insights,
        items: [topInsight],
      });
    });
    await screen.findByLabelText('Review: Role 1, Acme');
    for (const label of [
      'Review: Role 1, Acme',
      /Role 2, Acme/u,
      /Role 3, Acme/u,
      'Open the self-ID screen',
    ] as const) {
      await fireEvent.press(await screen.findByLabelText(label));
    }
    await fireEvent.press(await screen.findByText('See all applications'));
    await fireEvent.press(await screen.findByText('See details and decide'));
    expect(opened.length).toBeGreaterThanOrEqual(6);
    for (const href of new Set(opened)) expect([href, routeExists(href)]).toEqual([href, true]);
  });
});
