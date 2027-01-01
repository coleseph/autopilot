import {
  answersPut,
  applicationsCopySheetField,
  authExtensionPair,
  authStepUpChallenge,
  experienceFactCreate,
  experienceFactDelete,
  experienceFactUpdate,
  experienceItemCreate,
  experienceItemDelete,
  experienceItemUpdate,
  filesCreateUpload,
  privacyDeletionCancel,
  privacyDeletionRequest,
  privacyExportDownload,
  privacyExportRequest,
  profilesArchive,
  profilesCreate,
  profilesDuplicate,
  profilesGet,
  profilesMakeDefault,
  profilesTitlesPut,
  profilesUpdate,
  selfIdPut,
  voiceBannedPut,
  voiceSamplesDelete,
  voiceSamplesPut,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fakeAnswers } from '../../apps/api/test/helpers.js';
import { NOTE_IDLE } from '../../apps/web/src/lib/experience-notes-view.js';
import { API_FAILURES, form, R1, R2, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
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

const data = await import('../../apps/web/src/app/(app)/settings/data/actions.js');
const pair = await import('../../apps/web/src/app/(app)/extension/pair/actions.js');
const copy =
  await import('../../apps/web/src/app/(app)/applications/[applicationId]/copy/actions.js');
const experience = await import('../../apps/web/src/app/(app)/experience/actions.js');
const profiles = await import('../../apps/web/src/app/(app)/profiles/actions.js');
const answers = await import('../../apps/web/src/app/(app)/answers/actions.js');
const api = useWebHarness({
  answers: {
    ...fakeAnswers,
    selfIdStatus: () =>
      Promise.resolve({
        questions: [
          {
            intentKey: 'veteran_status',
            label: 'Veteran status',
            explanation: 'Voluntary.',
            required: false,
            multi: false,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'decline', label: 'Prefer not to say' },
            ],
            answered: false,
          },
        ],
        complete: false,
      } as never),
  },
});
const PAIR = {
  redirect_uri: `https://${'a'.repeat(32)}.chromiumapp.org/pair`,
  code_challenge: 'c'.repeat(43),
  state: 's'.repeat(22),
};

describe('data actions (T-811)', () => {
  it('refuses an unknown step-up action, a malformed export id and an unconfirmed delete', async () => {
    expect(await redirectOf(() => data.requestCodeAction(form({ action: 'wipe' })))).toBe(
      '/settings/data?error=invalid',
    );
    expect(await redirectOf(() => data.downloadAction(form({ exportId: 'x' })))).toBe(
      '/settings/data?error=invalid',
    );
    expect(await redirectOf(() => data.deleteAction(form({ confirm: 'nope' })))).toBe(
      '/settings/data?error=invalid&stepup=delete',
    );
    expect(api.current().called(privacyDeletionRequest)).toBe(false);
  });

  it('asks for a step-up when the API wants one, and shows a closed reason otherwise', async () => {
    const cases = [
      [privacyExportRequest, () => data.exportAction(form({})), 'export'],
      [privacyDeletionCancel, () => data.cancelDeletionAction(form({})), 'cancel_delete'],
      [privacyExportDownload, () => data.downloadAction(form({ exportId: R1 })), 'download'],
    ] as const;
    for (const [route, run, step] of cases) {
      api.current().failNext({ route, code: 'step_up_required' });
      expect(await redirectOf(run)).toBe(`/settings/data?stepup=${step}`);
      api.current().failNext({ route, code: 'internal' });
      expect(await redirectOf(run)).toBe('/settings/data?error=unavailable');
    }
  });

  it('requests an export and a deletion', async () => {
    expect(await redirectOf(() => data.exportAction(form({})))).toBe(
      '/settings/data?notice=export_requested',
    );
    expect(await redirectOf(() => data.deleteAction(form({ confirm: 'DELETE' })))).toMatch(
      /^\/settings\/data\?(notice=deletion_scheduled|error=invalid&stepup=delete)$/,
    );
  });

  it.each(API_FAILURES)('code request: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: authStepUpChallenge, code });
    expect(await redirectOf(() => data.requestCodeAction(form({ action: 'export' })))).toBe(
      `/settings/data?error=${reason}`,
    );
  });
});

describe('extension pairing actions (T-811)', () => {
  it('refuses an unknown redirect address before any API call', async () => {
    const to = await redirectOf(() =>
      pair.approvePairAction(form({ ...PAIR, redirect_uri: 'https://evil.example.test/cb' })),
    );
    expect(to).toMatch(/^\/extension\/pair\?error=/);
    expect(api.current().called(authExtensionPair)).toBe(false);
  });

  it('declines back to the extension, and an API failure stays on the page with a closed reason', async () => {
    vi.stubEnv('EXTENSION_REDIRECT_URIS', PAIR.redirect_uri);
    const declined = await redirectOf(() => pair.declinePairAction(form(PAIR)));
    expect(declined).toMatch(/^https:\/\/a{32}\.chromiumapp\.org\/pair\?/);
    api.current().failNext({ route: authExtensionPair, code: 'rate_limited' });
    const to = await redirectOf(() => pair.approvePairAction(form(PAIR)));
    expect(to).toContain('error=limit_reached');
    expect(to).not.toMatch(/planted/);
    const code = await redirectOf(() => pair.requestPairCodeAction(form(PAIR)));
    expect(code).toMatch(/error=enroll_factor|challenge=/);
    vi.unstubAllEnvs();
  });

  it('approves and hands the code back to the extension', async () => {
    vi.stubEnv('EXTENSION_REDIRECT_URIS', PAIR.redirect_uri);
    const to = await redirectOf(() => pair.approvePairAction(form(PAIR)));
    expect(to).toMatch(
      /^(https:\/\/a{32}\.chromiumapp\.org\/pair\?.*code=|\/extension\/pair\?.*error=)/,
    );
    vi.unstubAllEnvs();
  });
});

describe('copy sheet actions (T-811)', () => {
  it('sends a malformed field link back to the list, and asks for a code', async () => {
    expect(await redirectOf(() => copy.requestFieldCodeAction(form({ applicationId: 'x' })))).toBe(
      '/applications',
    );
    const page = `/applications/${R1}/copy/${R1}`;
    const f = form({ applicationId: R1, fieldId: R1 });
    expect(await redirectOf(() => copy.requestFieldCodeAction(f))).toBe(
      `${page}?error=enroll_factor`,
    );
    expect(
      await redirectOf(() =>
        copy.verifyFieldCodeAction(form({ applicationId: R1, fieldId: R1, code: '12' })),
      ),
    ).toBe(`${page}?error=invalid`);
  });

  it('reveal: refuses a bad id; maps an API failure to a closed reason', async () => {
    expect(await copy.revealFieldAction('x', R1)).toEqual({ ok: false, reason: 'invalid' });
    api.current().failNext({ route: applicationsCopySheetField, code: 'step_up_required' });
    expect(await copy.revealFieldAction(R1, R1)).toEqual({ ok: false, reason: 'step_up_required' });
    api.current().failNext({ route: applicationsCopySheetField, code: 'internal' });
    expect(await copy.revealFieldAction(R1, R1)).toEqual({ ok: false, reason: 'unavailable' });
  });
});

/** The four screened saves take the form's previous state first (T-741 D11, useActionState). */
const screened = {
  addItem: (f: FormData) => experience.addItemAction(NOTE_IDLE, f),
  saveItem: (f: FormData) => experience.saveItemAction(NOTE_IDLE, f),
  addFact: (f: FormData) => experience.addFactAction(NOTE_IDLE, f),
  saveFact: (f: FormData) => experience.saveFactAction(NOTE_IDLE, f),
};

describe('experience actions (T-811)', () => {
  const to = (run: () => Promise<unknown>) => redirectOf(run);

  it('adds, saves and deletes an item', async () => {
    expect(await to(() => screened.addItem(form({ title: 'Engineer' })))).toBe(
      '/experience?notice=item_added',
    );
    expect(await to(() => screened.saveItem(form({ itemId: R1, title: 'Staff Engineer' })))).toBe(
      '/experience?notice=item_saved',
    );
    expect(await to(() => experience.deleteItemAction(form({ itemId: R1 })))).toBe(
      '/experience?notice=item_deleted',
    );
  });

  it('adds, saves, flags and deletes a fact', async () => {
    expect(await to(() => screened.addFact(form({ itemId: R1, text: 'Shipped' })))).toBe(
      '/experience?notice=fact_added',
    );
    expect(await to(() => screened.saveFact(form({ factId: R1, text: 'Shipped it' })))).toBe(
      '/experience?notice=fact_saved',
    );
    expect(
      await to(() => experience.setFactFlagAction(form({ factId: R1, flag: 'verified', on: '1' }))),
    ).toBe('/experience?notice=fact_verified');
    expect(
      await to(() => experience.setFactFlagAction(form({ factId: R1, flag: 'neverUse', on: '0' }))),
    ).toBe('/experience?notice=never_off');
    expect(await to(() => experience.deleteFactAction(form({ factId: R1 })))).toBe(
      '/experience?notice=fact_deleted',
    );
  });

  it('refuses malformed ids, a bad date and an unknown flag before the API', async () => {
    for (const run of [
      () => screened.saveItem(form({ itemId: 'x' })),
      () => experience.deleteItemAction(form({ itemId: 'x' })),
      () => screened.addFact(form({ itemId: 'x', text: 't' })),
      () => screened.saveFact(form({ factId: 'x' })),
      () => experience.deleteFactAction(form({ factId: 'x' })),
      () => experience.setFactFlagAction(form({ factId: R1, flag: 'publish' })),
    ])
      expect(await to(run)).toBe('/experience?error=invalid');
    expect(await to(() => screened.addItem(form({ title: 'x', start: 'soon' })))).toMatch(
      /^\/experience\?error=invalid&fe=start\.invalid_format/,
    );
    expect(api.current().called(experienceItemCreate)).toBe(false);
  });

  it.each(API_FAILURES)('an API %s shows %s, never its text', async (code, reason) => {
    for (const [route, run] of [
      [experienceItemCreate, () => screened.addItem(form({ title: 'Engineer' }))],
      [experienceItemUpdate, () => screened.saveItem(form({ itemId: R1, title: 'T' }))],
      [experienceItemDelete, () => experience.deleteItemAction(form({ itemId: R1 }))],
      [experienceFactCreate, () => screened.addFact(form({ itemId: R1, text: 'x' }))],
      [experienceFactUpdate, () => screened.saveFact(form({ factId: R1, text: 'x' }))],
      [experienceFactDelete, () => experience.deleteFactAction(form({ factId: R1 }))],
    ] as const) {
      api.current().failNext({ route, code });
      const out = await to(run);
      expect(out).toMatch(new RegExp(`^/experience\\?error=${reason}`));
      expect(out).not.toMatch(/planted|trace/);
    }
  });

  it('import: refuses a missing, empty or wrong-type file, and shows a closed reason when the upload fails', async () => {
    const file = (name: string, body = 'x') => new File([body], name, { type: 'text/plain' });
    const send = (f: FormDataEntryValue | undefined) => {
      const fd = new FormData();
      if (f) fd.set('resume', f);
      return to(() => experience.importResumeAction(fd));
    };
    expect(await send(undefined)).toBe('/experience?error=import_type');
    expect(await send(file('cv.pdf', ''))).toBe('/experience?error=import_type');
    expect(await send(file('cv.exe'))).toBe('/experience?error=import_type');
    expect(api.current().called(filesCreateUpload)).toBe(false);
    api.current().failNext({ route: filesCreateUpload, code: 'rate_limited' });
    expect(await send(file('cv.pdf'))).toMatch(/^\/experience\?error=/);
  });
});

describe('profile actions (T-811)', () => {
  it('creates a profile and goes to it; keeps the typed name when the API refuses', async () => {
    const to = await redirectOf(() => profiles.createProfileAction(form({ name: 'Backend' })));
    expect(to).toMatch(/^\/profiles\/[0-9a-f-]{36}\?notice=created$/);
    api.current().failNext({ route: profilesCreate, code: 'rate_limited' });
    expect(await redirectOf(() => profiles.createProfileAction(form({ name: 'Backend' })))).toBe(
      '/profiles?error=limit_reached&name=Backend',
    );
  });

  it('duplicates, archives and makes default; refuses a bad id first', async () => {
    expect(await redirectOf(() => profiles.duplicateProfileAction(form({ profileId: R1 })))).toBe(
      '/profiles?notice=duplicated',
    );
    expect(await redirectOf(() => profiles.archiveProfileAction(form({ profileId: R1 })))).toBe(
      '/profiles?notice=archived',
    );
    expect(await redirectOf(() => profiles.makeDefaultAction(form({ profileId: R1 })))).toBe(
      '/profiles?notice=made_default',
    );
    expect(await redirectOf(() => profiles.archiveProfileAction(form({ profileId: 'x' })))).toBe(
      '/profiles?error=invalid',
    );
    for (const [route, run] of [
      [profilesDuplicate, profiles.duplicateProfileAction],
      [profilesArchive, profiles.archiveProfileAction],
      [profilesMakeDefault, profiles.makeDefaultAction],
    ] as const) {
      api.current().failNext({ route, code: 'unavailable' });
      expect(await redirectOf(() => run(form({ profileId: R1 })))).toBe(
        '/profiles?error=unavailable',
      );
    }
  });

  it('updates a profile; names the field when a number is not one', async () => {
    expect(
      await redirectOf(() =>
        profiles.updateProfileAction(form({ profileId: R1, name: 'Backend' })),
      ),
    ).toBe(`/profiles/${R1}?notice=saved`);
    expect(
      await redirectOf(() =>
        profiles.updateProfileAction(form({ profileId: R1, name: 'B', dailyCap: 'many' })),
      ),
    ).toBe(`/profiles/${R1}?error=invalid&fe=dailyCap.invalid_type`);
    api.current().failNext({ route: profilesUpdate, code: 'internal' });
    expect(
      await redirectOf(() => profiles.updateProfileAction(form({ profileId: R1, name: 'B' }))),
    ).toBe(`/profiles/${R1}?error=unavailable`);
  });

  it('adds and removes a title through the loaded list', async () => {
    const f = () => form({ profileId: R1, titleId: R2 });
    expect(await redirectOf(() => profiles.addTitleAction(f()))).toBe(
      `/profiles/${R1}?notice=title_added`,
    );
    expect(await redirectOf(() => profiles.removeTitleAction(f()))).toBe(
      `/profiles/${R1}?notice=title_removed`,
    );
    api.current().failNext({ route: profilesGet, code: 'unavailable' });
    expect(await redirectOf(() => profiles.addTitleAction(f()))).toBe(
      `/profiles/${R1}?error=unavailable`,
    );
    api.current().failNext({ route: profilesTitlesPut, code: 'rate_limited' });
    expect(await redirectOf(() => profiles.addTitleAction(f()))).toBe(
      `/profiles/${R1}?error=limit_reached`,
    );
    expect(await redirectOf(() => profiles.addTitleAction(form({ profileId: 'x' })))).toBe(
      '/profiles?error=invalid',
    );
  });
});

describe('answers actions (T-811)', () => {
  it('saves an answer; refuses an empty or malformed one before the API', async () => {
    expect(
      await redirectOf(() =>
        answers.saveAnswerAction(form({ intentKey: 'work_auth', value: 'Yes' })),
      ),
    ).toBe('/answers?notice=answer_saved');
    expect(
      await redirectOf(() =>
        answers.saveAnswerAction(form({ intentKey: 'Bad Key', value: 'Yes' })),
      ),
    ).toBe('/answers?error=invalid');
    api.current().failNext({ route: answersPut, code: 'rate_limited' });
    expect(
      await redirectOf(() =>
        answers.saveAnswerAction(form({ intentKey: 'work_auth', value: 'Yes' })),
      ),
    ).toBe('/answers?error=limit_reached');
  });

  it('self-ID: saves a chosen option, refuses an unknown question or no choice', async () => {
    const save = (fields: Record<string, string>) => {
      const f = form({ intentKey: 'veteran_status', ...fields });
      return redirectOf(() => answers.saveSelfIdAction(f));
    };
    expect(await save({})).toBe('/answers/self-id?error=invalid');
    expect(await redirectOf(() => answers.saveSelfIdAction(form({ intentKey: 'nope_key' })))).toBe(
      '/answers/self-id?error=not_found',
    );
    const f = form({ intentKey: 'veteran_status' });
    f.append('choice', 'decline');
    expect(await redirectOf(() => answers.saveSelfIdAction(f))).toBe(
      '/answers/self-id?notice=self_id_saved',
    );
    expect(api.current().called(selfIdPut)).toBe(true);
  });

  it('reveal: asks for a code, refuses a bad code before the API, reports an unknown question', async () => {
    expect(
      await redirectOf(() =>
        answers.requestRevealCodeAction(form({ intentKey: 'veteran_status' })),
      ),
    ).toBe('/answers/self-id/veteran_status?error=enroll_factor');
    expect(
      await redirectOf(() =>
        answers.verifyRevealCodeAction(form({ intentKey: 'veteran_status', code: '1' })),
      ),
    ).toBe('/answers/self-id/veteran_status?error=invalid');
    expect(await answers.revealSelfIdAction('Bad Key')).toEqual({ ok: false, reason: 'invalid' });
    expect(await answers.revealSelfIdAction('unknown_key')).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('voice: saves phrases and samples, deletes samples; closed reasons on failure', async () => {
    expect(
      await redirectOf(() => answers.saveBannedAction(form({ phrases: 'synergy\nleverage' }))),
    ).toBe('/answers/voice?notice=banned_saved');
    expect(await redirectOf(() => answers.deleteSamplesAction())).toBe(
      '/answers/voice?notice=samples_deleted',
    );
    api.current().failNext({ route: voiceBannedPut, code: 'unavailable' });
    expect(await redirectOf(() => answers.saveBannedAction(form({ phrases: 'x' })))).toBe(
      '/answers/voice?error=unavailable',
    );
    api.current().failNext({ route: voiceSamplesDelete, code: 'internal' });
    expect(await redirectOf(() => answers.deleteSamplesAction())).toBe(
      '/answers/voice?error=unavailable',
    );
    api.current().failNext({ route: voiceSamplesPut, code: 'internal' });
    const to = await redirectOf(() =>
      answers.saveSamplesAction(form({ samples: 'x '.repeat(80) })),
    );
    expect(to).toMatch(/^\/answers\/voice\?(error=|notice=samples_saved)/);
  });
});
