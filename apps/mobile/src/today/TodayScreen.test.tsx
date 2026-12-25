/* eslint-disable max-lines-per-function -- test files: one describe per behaviour group, each case is short */
/**
 * T-916: the Today screen against a fake API. Each test names the acceptance criterion or the screen
 * definition of done (docs/plan/mobile/04_ROADMAP.md) it covers.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Alert } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { SECTION_CAP, buildToday } from '@autopilot/app-client/today';
import { OFFLINE_WRITE, UNKNOWN_OUTCOME } from '../data';
import { expectAccessible } from '../ui/test-support';
import { TodayScreen } from './TodayScreen';
import {
  application,
  fieldItem,
  id,
  insights,
  makeApi,
  page,
  renderWithData,
  topInsight,
  type Api,
} from './rig';

const NOW = new Date('2026-12-19T12:00:00.000Z');
const opened: string[] = [];
const open = (href: string) => {
  opened.push(href);
};
const resolved = (n: number, resolution: string, outcome: string) => ({
  itemId: id(n),
  applicationId: id(n + 100),
  resolution,
  outcome,
});

async function mount(setup: (api: Api) => void = () => {}) {
  const { api, transport } = makeApi();
  api.answer('GET /v1/needs-you', page([]));
  api.answer('GET /v1/applications', page([]));
  api.answer('GET /v1/insights', insights);
  setup(api);
  await renderWithData(<TodayScreen open={open} now={() => NOW} />, api, transport);
  return api;
}

const posts = (api: Api) => api.seen.filter((s) => s.key.startsWith('POST'));

beforeEach(() => {
  opened.length = 0;
});

describe('Today: lists and counts', () => {
  it('T-916 AC 2: the stat tiles and lists match the web rules for the same account', async () => {
    const apps = [
      application(1, 'awaiting_review', '2026-12-18T00:00:00.000Z'),
      application(2, 'approved', '2026-12-17T00:00:00.000Z'),
      application(3, 'interview_requested', '2026-12-17T12:00:00.000Z'),
      application(4, 'submitted', '2026-12-01T12:00:00.000Z'),
      application(5, 'submitted', '2026-12-18T12:00:00.000Z'),
      application(6, 'rejected', '2026-12-01T12:00:00.000Z'),
    ];
    await mount((api) => {
      api.answer('GET /v1/applications', page(apps));
    });
    const view = buildToday(
      apps.map((a) => ({ ...a, state: a.state as never })),
      NOW,
    );
    expect([
      view.oneTap.entries.length,
      view.interviews.entries.length,
      view.followUps.entries.length,
    ]).toEqual([2, 1, 1]);
    expect(await screen.findByLabelText('Ready to review, 2')).toBeTruthy();
    expect(screen.getByLabelText('Interviews to schedule, 1')).toBeTruthy();
    expect(screen.getByLabelText('Follow-ups due, 1')).toBeTruthy();
    expect(screen.getByLabelText('Review: Role 2, Acme')).toBeTruthy();
    expect(screen.getByText('They asked for an interview 2 days ago. Pick a time.')).toBeTruthy();
  });

  it('opens an application from its row on the phone page for that application', async () => {
    await mount((api) => {
      api.answer(
        'GET /v1/applications',
        page([application(1, 'awaiting_review', '2026-12-18T00:00:00.000Z')]),
      );
    });
    await fireEvent.press(await screen.findByLabelText('Review: Role 1, Acme'));
    expect(opened).toEqual([`/applications/${id(1)}`]);
  });

  it('shows empty states for each list and the insight', async () => {
    await mount();
    expect(await screen.findByText('Nothing needs you right now')).toBeTruthy();
    expect(screen.getByText('Nothing to review')).toBeTruthy();
    expect(screen.getByText('No interviews waiting')).toBeTruthy();
    expect(screen.getByText('No follow-ups due')).toBeTruthy();
    expect(screen.getByText('No insight yet')).toBeTruthy();
  });

  it('shows each section as loading until its own read answers', async () => {
    await mount((api) => {
      api.hang('GET /v1/needs-you');
      api.hang('GET /v1/applications');
    });
    expect(await screen.findByRole('progressbar', { name: 'Loading what needs you' })).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Loading your queues' })).toBeTruthy();
    expect(await screen.findByText('No insight yet')).toBeTruthy();
  });

  it('shows closed error wording and the reference when one read fails, and retries it', async () => {
    const api = await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        { error: { code: 'unavailable', message: 'boom', traceId: 'abcdef0123456789' } },
        503,
      );
    });
    expect(await screen.findByText('Could not load what needs you')).toBeTruthy();
    expect(
      screen.getByText('Something went wrong on our side. Try again in a moment.'),
    ).toBeTruthy();
    expect(screen.queryByText(/boom/u)).toBeNull();
    expect(screen.getByText('Nothing to review')).toBeTruthy();
    api.answer('GET /v1/needs-you', page([fieldItem(1)]));
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Backend Engineer at Example Payments')).toBeTruthy();
  });

  it('a rate limited read says to wait, not that the item was answered', async () => {
    await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        { error: { code: 'rate_limited', message: 'm', traceId: 't' } },
        429,
      );
    });
    expect(
      await screen.findByText('Too many requests right now. Try again in a moment.'),
    ).toBeTruthy();
    expect(screen.queryByText('That item was already answered.')).toBeNull();
  });

  it('a signed-out answer shows the session text, not a list', async () => {
    await mount((a) => {
      a.answer(
        'GET /v1/applications',
        { error: { code: 'unauthenticated', message: 'm', traceId: 't' } },
        401,
      );
    });
    expect(await screen.findByText('Your session has ended. Sign in again.')).toBeTruthy();
  });
});

/** The routes under src/app as segment lists: `(group)` folders vanish, `index` is the folder itself. */
function appRoutes(dir = join(__dirname, '..', 'app'), prefix: readonly string[] = []): string[][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory())
      return appRoutes(join(dir, e.name), /^\(.*\)$/u.test(e.name) ? prefix : [...prefix, e.name]);
    const name = e.name.replace(/\.tsx?$/u, '');
    if (name === e.name || name === '_layout') return [];
    return [name === 'index' ? [...prefix] : [...prefix, name]];
  });
}

/** True when `href` matches a route file: a `[param]` segment matches any one segment. */
function routeExists(href: string): boolean {
  const parts = href.split('/').filter(Boolean);
  return appRoutes().some(
    (r) =>
      r.length === parts.length &&
      r.every((seg, i) => /^\[[^\]]+\]$/u.test(seg) || seg === parts[i]),
  );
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

describe('Today: accessibility', () => {
  it('T-916 screens: every control has a role, a name and a state, with items and queues on screen', async () => {
    await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        page([fieldItem(1, { options: ['Yes', 'No'] }), fieldItem(2, { kind: 'action' })]),
      );
      a.answer(
        'GET /v1/applications',
        page([application(1, 'awaiting_review', '2026-12-18T00:00:00.000Z')]),
      );
    });
    await screen
      .findByText('Backend Engineer at Example Payments', {}, { timeout: 3000 })
      .catch(() => undefined);
    await screen.findByLabelText('Review: Role 1, Acme');
    expectAccessible();
  });
});

describe('Today: the insight card', () => {
  it('says how far along the person is when the sample is too small', async () => {
    await mount((api) => {
      api.answer('GET /v1/insights', { ...insights, totals: { ...insights.totals, resolved: 2 } });
    });
    expect(
      await screen.findByText(
        'Not enough applications to say anything reliable yet: 2 of the 5 we need. We will not guess from less.',
      ),
    ).toBeTruthy();
  });

  it('shows a failure of its own without touching the lists', async () => {
    await mount((api) => {
      api.answer(
        'GET /v1/insights',
        { error: { code: 'unavailable', message: 'm', traceId: 't' } },
        503,
      );
    });
    expect(await screen.findByText('Could not load your insight')).toBeTruthy();
    expect(screen.getByText('Nothing to review')).toBeTruthy();
  });
});

describe('Today: answering a needs-you item', () => {
  it('T-916 AC 1: save to my answers sends the same body web sends', async () => {
    const api = await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1)]));
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'answered_saved', 'resumed'));
    });
    await fireEvent.changeText(
      await screen.findByLabelText('Your answer, required'),
      '  Two weeks  ',
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]).toEqual({
      key: `POST /v1/needs-you/${id(1)}/resolve`,
      body: { action: 'answer', text: 'Two weeks', save: true },
    });
    expect(await screen.findByText('Thanks. The application is moving again.')).toBeTruthy();
  });

  it('T-916 AC 1: for this application only sends save false, and a non-savable item offers only that', async () => {
    const api = await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1, { canSave: false })]));
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'answered_once', 'waiting'));
    });
    await fireEvent.changeText(await screen.findByLabelText('Your answer, required'), 'Remote');
    expect(screen.queryByText('Save to my answers for future applications')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]?.body).toEqual({ action: 'answer', text: 'Remote', save: false });
  });

  it('T-916 AC 1: an item with choices sends the chosen option', async () => {
    const api = await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1, { options: ['Yes', 'No'] })]));
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'answered_saved', 'none'));
    });
    await fireEvent.press(await screen.findByLabelText(/Your answer, required/u));
    await fireEvent.press(await screen.findByText('Yes'));
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]?.body).toEqual({ action: 'answer', text: 'Yes', save: true });
  });

  it('the suggestion opens from its own button and its text prefills the answer', async () => {
    await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        page([
          fieldItem(1, {
            suggestion: { text: 'Two weeks', facts: [{ id: id(9), text: 'Left Acme in 2025' }] },
          }),
        ]),
      );
    });
    expect(await screen.findByDisplayValue('Two weeks')).toBeTruthy();
    expect(screen.queryByText('Left Acme in 2025')).toBeNull();
    await fireEvent.press(screen.getByText('Suggested answer, from your experience'));
    expect(screen.getByText('\u2022 Left Acme in 2025')).toBeTruthy();
  });

  it('T-916 AC 1: an action item is marked done with no text, and a sensitive one never shows an input', async () => {
    const api = await mount((a) => {
      a.answer(
        'GET /v1/needs-you',
        page([
          fieldItem(1, { kind: 'action', reason: 'captcha_or_login_wall', questionText: null }),
          fieldItem(2, { sensitive: true, questionText: 'Veteran status' }),
        ]),
      );
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'done', 'resuming'));
      a.answer(`POST /v1/needs-you/${id(2)}/resolve`, resolved(2, 'done', 'none'));
    });
    await fireEvent.press(await screen.findByText('I have done it'));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]?.body).toEqual({ action: 'done' });
    expect(screen.queryByLabelText('Your answer, required')).toBeNull();
    await fireEvent.press(screen.getByText('Open the self-ID screen'));
    expect(opened).toEqual(['/more/answers']);
    await fireEvent.press(screen.getByText('I have set it'));
    await waitFor(() => {
      expect(posts(api)).toHaveLength(2);
    });
    expect(posts(api)[1]?.body).toEqual({ action: 'done' });
  });

  it('T-916 AC 1: withdraw asks first, sends nothing on cancel and withdraw once on confirm', async () => {
    const api = await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1)]));
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'withdrawn', 'withdrawn'));
    });
    const alert = jest.spyOn(Alert, 'alert');
    await fireEvent.press(await screen.findByText('Withdraw this application'));
    const buttons = alert.mock.calls[0]?.[2] ?? [];
    await act(() => {
      buttons.find((b) => b.style === 'cancel')?.onPress?.();
      return Promise.resolve();
    });
    expect(posts(api)).toHaveLength(0);
    await fireEvent.press(screen.getByText('Withdraw this application'));
    const again = alert.mock.calls[1]?.[2] ?? [];
    await act(() => {
      again.find((b) => b.style === 'destructive')?.onPress?.();
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(posts(api)).toHaveLength(1);
    });
    expect(posts(api)[0]?.body).toEqual({ action: 'withdraw' });
    expect(await screen.findByText('The application was withdrawn.')).toBeTruthy();
    alert.mockRestore();
  });

  it('after an answer the queue and the lists are read again', async () => {
    const api = await mount((a) => {
      a.answer('GET /v1/needs-you', page([fieldItem(1)]));
      a.answer(`POST /v1/needs-you/${id(1)}/resolve`, resolved(1, 'answered_once', 'none'));
    });
    await fireEvent.changeText(await screen.findByLabelText('Your answer, required'), 'x');
    api.answer('GET /v1/needs-you', page([]));
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
    expect(await screen.findByText('Nothing needs you right now')).toBeTruthy();
    expect(api.seen.filter((s) => s.key === 'GET /v1/needs-you')).toHaveLength(2);
  });
});

describe('Today: failed and unsure writes', () => {
  const field = (a: Api) => {
    a.answer('GET /v1/needs-you', page([fieldItem(1)]));
  };
  const submit = async () => {
    await fireEvent.changeText(await screen.findByLabelText('Your answer, required'), 'x');
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
  };

  it('a refused answer shows the closed text and the reference, never the API message', async () => {
    await mount((a) => {
      field(a);
      a.answer(
        `POST /v1/needs-you/${id(1)}/resolve`,
        { error: { code: 'conflict', message: 'secret detail', traceId: 'cafe0123456789ab' } },
        409,
      );
    });
    await submit();
    expect(await screen.findByText('That item was already answered.')).toBeTruthy();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeTruthy();
    expect(screen.queryByText(/secret detail/u)).toBeNull();
  });

  it('a write that gets no response says it may have gone through and is sent once', async () => {
    const api = await mount((a) => {
      field(a);
      a.drop(`POST /v1/needs-you/${id(1)}/resolve`);
    });
    await submit();
    expect(await screen.findByText(UNKNOWN_OUTCOME)).toBeTruthy();
    expect(posts(api)).toHaveLength(1);
  });

  it('a second tap while the first is pending sends nothing more', async () => {
    const api = await mount((a) => {
      field(a);
      a.hang(`POST /v1/needs-you/${id(1)}/resolve`);
    });
    await submit();
    await fireEvent.press(screen.getByRole('button', { name: 'Use this answer' }));
    await fireEvent.press(screen.getByText('Withdraw this application'));
    expect(posts(api)).toHaveLength(1);
  });

  it('offline: the write is not sent and the offline text shows', async () => {
    const api = await mount(field);
    api.client.markNoResponse();
    await submit();
    expect(await screen.findByText(OFFLINE_WRITE)).toBeTruthy();
    expect(posts(api)).toHaveLength(0);
  });

  it('an answer with no text cannot be sent', async () => {
    const api = await mount(field);
    await fireEvent.press(await screen.findByRole('button', { name: 'Use this answer' }));
    expect(posts(api)).toHaveLength(0);
  });
});
