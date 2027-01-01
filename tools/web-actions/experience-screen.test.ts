/** T-741 D11 on the by-hand forms: the screen's two answers come back as a state, never a redirect. */
import {
  experienceFactCreate,
  experienceFactUpdate,
  experienceItemCreate,
  experienceItemUpdate,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { NOTE_IDLE } from '../../apps/web/src/lib/experience-notes-view.js';
import { form, R1, redirectOf, useWebHarness } from './harness.js';

const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const experience = await import('../../apps/web/src/app/(app)/experience/actions.js');
const api = useWebHarness();
const QUESTION = 'Is this about your work, and not about your own health, religion or background?';
const detail = (path: string, code: string) => [{ path, code, message: 'planted' }];

describe('the screen on the by-hand forms (T-741 D11)', () => {
  it.each([
    [
      'a fact',
      experienceFactCreate,
      () => experience.addFactAction(NOTE_IDLE, form({ text: 'a story' })),
    ],
    [
      'an edited fact',
      experienceFactUpdate,
      () => experience.saveFactAction(NOTE_IDLE, form({ factId: R1, text: 'a story' })),
    ],
    [
      'an entry',
      experienceItemCreate,
      () => experience.addItemAction(NOTE_IDLE, form({ title: 'Volunteer' })),
    ],
    [
      'an edited entry',
      experienceItemUpdate,
      () => experience.saveItemAction(NOTE_IDLE, form({ itemId: R1, title: 'Volunteer' })),
    ],
  ] as const)('asks the one fixed question for %s that is unsure', async (_n, route, run) => {
    api.current().failNext({
      route,
      code: 'invalid_request',
      details: detail('text', 'screen_unsure'),
    });
    const r = await run();
    expect(r).toMatchObject({ askAboutWork: true, error: QUESTION });
    expect(JSON.stringify(r)).not.toContain('planted');
  });

  it('the unsure state carries what was typed, so a form reset cannot lose an edit', async () => {
    api.current().failNext({
      route: experienceItemCreate,
      code: 'invalid_request',
      details: detail('title', 'screen_unsure'),
    });
    const r = await experience.addItemAction(
      NOTE_IDLE,
      form({ title: 'Chess club lead', employer: 'Lincoln High' }),
    );
    expect(r.askAboutWork).toBe(true);
    expect(r.values).toEqual({ title: 'Chess club lead', employer: 'Lincoln High' });
  });

  it.each(['screen_unsure', 'screen_cut'] as const)(
    'an item answered %s hands back kind, dates and the current-job box, not only the words',
    async (code) => {
      api.current().failNext({
        route: experienceItemCreate,
        code: 'invalid_request',
        details: detail('title', code),
      });
      const r = await experience.addItemAction(
        NOTE_IDLE,
        form({
          itemId: R1,
          kind: 'volunteer',
          title: 'Chess club lead',
          employer: 'Lincoln High',
          location: 'Austin',
          startMonth: '2024-09',
          endMonth: '',
          isCurrent: 'on',
        }),
      );
      expect(r.values).toMatchObject({
        kind: 'volunteer',
        title: 'Chess club lead',
        employer: 'Lincoln High',
        location: 'Austin',
        startMonth: '2024-09',
        isCurrent: 'on',
      });
      expect(r.values).not.toHaveProperty('itemId');
    },
  );

  it('a yes goes back with aboutWork and then redirects as usual', async () => {
    expect(
      await redirectOf(() =>
        experience.addFactAction(NOTE_IDLE, form({ text: 'a story', aboutWork: '1' })),
      ),
    ).toBe('/experience?notice=fact_added');
    expect(api.current().called(experienceFactCreate)).toBe(true);
  });

  it('hands back the text without the cut part, and says nothing about what was cut', async () => {
    api.current().failNext({
      route: experienceFactCreate,
      code: 'invalid_request',
      details: detail('text', 'screen_cut'),
    });
    const r = await experience.addFactAction(
      NOTE_IDLE,
      form({ text: 'Ran the club. My SSN is 123-45-6789.' }),
    );
    expect(r.askAboutWork).toBe(false);
    expect(r.values['text']).not.toContain('6789');
    expect(r.error).not.toMatch(/ssn|number|health|religion/i);
  });

  it('other refusals still redirect with the usual field errors', async () => {
    api.current().failNext({
      route: experienceFactCreate,
      code: 'invalid_request',
      details: detail('text', 'too_small'),
    });
    expect(
      await redirectOf(() => experience.addFactAction(NOTE_IDLE, form({ text: 'x' }))),
    ).toMatch(/^\/experience\?error=invalid/);
  });
});
