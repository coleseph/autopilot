/**
 * T-969 part 1 (docs/design/T-969.md): the shared copy builder (D6, condition 7), the new coverage
 * refusals (D11, condition 2), the employer-terms rule (condition 15) and the in-app send route (D3).
 */
import { SharedApplicationPayload, type SendScope } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { coversSend, type ApprovalRow, type SendFacts } from '../policy/approval.js';
import { placeApplication } from '../policy/placement.js';
import { not, with_ } from '../policy/test-helpers.js';
import {
  chooseSendRoute,
  EXTENSION_FRESH_MS,
  RUNNER_QUIET_MS,
  type SendRouteInput,
} from '../policy/send-route.js';
import { buildSharedPayload, type SharedPayloadDraft } from './payload.js';
import { EMPLOYER_TERMS_AUTO_SEND_VERSION, inAppTermsMode, ORG_NEW_DAYS } from './rules.js';

const FORM = {
  id: '6b0e8c0a-3b8f-4f0e-9d0e-2c1f0b7f5a11',
  fieldKeys: ['lib_work_authorization', 'custom_why', 'lib_skills', 'selfid_gender', 'custom_g'],
  // `custom_g` stands for a self-ID field named without the prefix: the set, not the name, decides.
  selfIdKeys: ['selfid_gender', 'custom_g'],
};
const DRAFT: SharedPayloadDraft = {
  displayName: 'Ada L',
  email: 'ada+jobs@example.com',
  phone: '+1 555 010 0101',
  resume: { fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: 2048 },
  coverText: 'Hello',
};

describe('buildSharedPayload (T-969 AC 2, D6)', () => {
  it('copies only the named fields, in form order', () => {
    const r = buildSharedPayload(
      DRAFT,
      [
        { key: 'lib_skills', value: ['ts', 'sql'] },
        { key: 'lib_work_authorization', value: true },
      ],
      FORM,
    );
    expect(r).toEqual({
      ok: true,
      payload: {
        version: 1,
        formVersionId: FORM.id,
        candidate: {
          displayName: 'Ada L',
          email: 'ada+jobs@example.com',
          phone: '+1 555 010 0101',
        },
        resume: { fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: 2048 },
        coverText: 'Hello',
        answers: [
          { key: 'lib_work_authorization', value: true },
          { key: 'lib_skills', value: ['ts', 'sql'] },
        ],
      },
    });
    if (r.ok) expect(SharedApplicationPayload.parse(r.payload)).toEqual(r.payload);
  });

  it('refuses the whole copy when any answer targets a self-ID field, whatever its key is called (D12)', () => {
    for (const key of ['selfid_gender', 'custom_g'])
      expect(
        buildSharedPayload(
          DRAFT,
          [
            { key: 'custom_why', value: 'ok' },
            { key, value: 'x' },
          ],
          FORM,
        ),
      ).toEqual({ ok: false, reason: 'self_id_answer' });
  });

  it('refuses an answer to a field the live form version does not have (condition 7)', () => {
    const r = buildSharedPayload(DRAFT, [{ key: 'lib_salary_expectation', value: '100' }], FORM);
    expect(r).toEqual({ ok: false, reason: 'unknown_field' });
  });

  it('refuses two answers to one field', () => {
    const a = { key: 'custom_why', value: 'x' };
    expect(buildSharedPayload(DRAFT, [a, a], FORM)).toEqual({
      ok: false,
      reason: 'duplicate_answer',
    });
  });

  it('never copies anything it was not asked to name, even when the inputs carry more', () => {
    const marker = 'MARKER-7f3a';
    const draft = {
      ...DRAFT,
      fit: marker,
      lane: marker,
      approvalId: marker,
      factIds: [marker],
      resume: { ...DRAFT.resume, objectKey: marker, userId: marker },
    } as unknown as SharedPayloadDraft;
    const answers = [{ key: 'custom_why', value: 'ok', factIds: [marker], intent: marker }];
    const r = buildSharedPayload(draft, answers, { ...FORM, orgId: marker } as typeof FORM);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain(marker);
  });

  it('refuses a value the strict schema refuses', () => {
    expect(buildSharedPayload({ ...DRAFT, email: 'not an email' }, [], FORM)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(
      buildSharedPayload(DRAFT, [{ key: 'custom_why', value: 'x'.repeat(10_001) }], FORM),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it('a copy with no resume and no cover is still a copy', () => {
    const r = buildSharedPayload({ ...DRAFT, resume: null, coverText: null }, [], FORM);
    expect(r.ok && r.payload.resume === null && r.payload.coverText === null).toBe(true);
  });

  it('copies an array answer, so the copy never aliases the input', () => {
    const skills = ['ts'];
    const r = buildSharedPayload(DRAFT, [{ key: 'lib_skills', value: skills }], FORM);
    skills.push('later');
    expect(r.ok && r.payload.answers[0]?.value).toEqual(['ts']);
  });
});

const V = 1;
const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const scope: SendScope = {
  profileIds: [P],
  dailyLimit: 5,
  minFit: 70,
  excludedCompanyIds: [C],
  answerGroups: ['contact', 'history'],
};
const approval: ApprovalRow = { approvalId: 'a-1', status: 'active', textVersion: V, scope };
const facts: SendFacts = {
  profileId: P,
  companyIds: ['33333333-3333-4333-8333-333333333333'],
  fit: 80,
  profileDailyCap: null,
  profileFitThreshold: null,
  coveredToday: 0,
  fields: [],
  provenancePassed: true,
  scamFlag: false,
  duplicate: false,
  companyBlocked: false,
  employerOrg: null,
};

describe('coversSend: in-app refusals (T-969 D11 and condition 2)', () => {
  it('an organisation verified 30 or more days ago is covered; an outside job is unaffected', () => {
    for (const verifiedDaysAgo of [ORG_NEW_DAYS, ORG_NEW_DAYS + 400])
      expect(coversSend(approval, { ...facts, employerOrg: { verifiedDaysAgo } }, V).covered).toBe(
        true,
      );
    expect(coversSend(approval, facts, V).covered).toBe(true);
    expect(ORG_NEW_DAYS).toBe(30);
  });

  it('an excluded company is named before a blocked one, and a block before a new organisation', () => {
    const all = {
      ...facts,
      companyIds: [C],
      companyBlocked: true,
      employerOrg: { verifiedDaysAgo: 1 },
    };
    expect(coversSend(approval, all, V)).toEqual({ covered: false, reason: 'company_excluded' });
    expect(coversSend(approval, { ...all, companyIds: [] }, V)).toEqual({
      covered: false,
      reason: 'company_blocked',
    });
  });

  it('facts without the new fields are not covered (fail closed)', () => {
    const noBlock: Partial<SendFacts> = { ...facts };
    delete noBlock.companyBlocked;
    const noOrg: Partial<SendFacts> = { ...facts };
    delete noOrg.employerOrg;
    for (const old of [noBlock, noOrg]) expect(coversSend(approval, old, V).covered).toBe(false);
    expect(
      coversSend(approval, { ...facts, employerOrg: { verifiedDaysAgo: -1 } }, V).covered,
    ).toBe(false);
  });

  it('places both as one click the person chooses, never as a send', () => {
    for (const reason of ['company_blocked', 'org_new'] as const) {
      const p = placeApplication(with_({ cover: not(reason) }));
      expect(p.outcome).toBe('click');
      expect(p.reasons.map((r) => [r.code, r.category])).toEqual([[reason, 'user_choice']]);
    }
  });
});

describe('inAppTermsMode (T-969 condition 15)', () => {
  it('allows automatic sending only after the organisation accepted the clause version', () => {
    expect(inAppTermsMode(EMPLOYER_TERMS_AUTO_SEND_VERSION)).toBe('auto_allowed');
    expect(inAppTermsMode(EMPLOYER_TERMS_AUTO_SEND_VERSION + 1)).toBe('auto_allowed');
    for (const v of [null, 0, EMPLOYER_TERMS_AUTO_SEND_VERSION - 0.5, Number.NaN])
      expect(inAppTermsMode(v)).toBe('one_click');
  });
});

describe('chooseSendRoute (T-957 D12, T-969 D3)', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const input = (patch: Partial<SendRouteInput>): SendRouteInput => ({
    formHost: 'greenhouse',
    extension: null,
    runnerOpen: false,
    now,
    ...patch,
  });
  const fresh = { lastSeenAt: ago(EXTENSION_FRESH_MS), paused: false };

  it('an in-app job always goes in the app, whatever else is open', () => {
    for (const extension of [null, fresh])
      for (const runnerOpen of [true, false])
        expect(chooseSendRoute(input({ formHost: 'autopilot', extension, runnerOpen }))).toBe(
          'in_app',
        );
  });

  it('no outside job ever goes in the app', () => {
    for (const formHost of ['greenhouse', 'lever', 'ashby'] as const)
      for (const extension of [null, fresh])
        for (const runnerOpen of [true, false])
          expect(chooseSendRoute(input({ formHost, extension, runnerOpen }))).not.toBe('in_app');
  });

  const rows: [string, Partial<SendRouteInput>, string][] = [
    ['fresh extension', { extension: fresh }, 'extension'],
    ['fresh extension beats an open runner', { extension: fresh, runnerOpen: true }, 'extension'],
    ['paused extension', { extension: { ...fresh, paused: true } }, 'wait'],
    [
      'extension seen 10 minutes and 1 ms ago',
      { extension: { lastSeenAt: ago(EXTENSION_FRESH_MS + 1), paused: false } },
      'wait',
    ],
    [
      'extension seen in the future',
      { extension: { lastSeenAt: ago(-1000), paused: false } },
      'wait',
    ],
    ['no extension, runner open', { runnerOpen: true }, 'runner'],
    ['no extension, runner closed', {}, 'wait'],
    [
      'extension seen within 24 hours, runner open',
      { extension: { lastSeenAt: ago(RUNNER_QUIET_MS), paused: false }, runnerOpen: true },
      'wait',
    ],
    [
      'extension quiet for over 24 hours, runner open',
      { extension: { lastSeenAt: ago(RUNNER_QUIET_MS + 1), paused: true }, runnerOpen: true },
      'runner',
    ],
  ];
  it.each(rows)('%s', (_name, patch, want) => {
    expect(chooseSendRoute(input(patch))).toBe(want);
  });

  it('waits on input that does not validate', () => {
    for (const bad of [null, {}, { ...input({}), formHost: 'workday' }, { ...input({}), extra: 1 }])
      expect(chooseSendRoute(bad)).toBe('wait');
  });
});
