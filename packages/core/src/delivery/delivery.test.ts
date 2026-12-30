/**
 * T-969 part 1 (docs/design/T-969.md): the shared copy builder (D6, condition 7) and the
 * employer-terms rule (condition 15). The coverage refusals and the send route are tested next to
 * their code in ../policy (in-app-cover.test.ts, send-route.test.ts), where mutation testing runs.
 */
import { SharedApplicationPayload } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { buildSharedPayload, type SharedPayloadDraft } from './payload.js';
import { EMPLOYER_TERMS_AUTO_SEND_VERSION, inAppTermsMode } from './rules.js';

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

describe('inAppTermsMode (T-969 condition 15)', () => {
  it('allows automatic sending only after the organisation accepted the clause version', () => {
    expect(inAppTermsMode(EMPLOYER_TERMS_AUTO_SEND_VERSION)).toBe('auto_allowed');
    expect(inAppTermsMode(EMPLOYER_TERMS_AUTO_SEND_VERSION + 1)).toBe('auto_allowed');
    for (const v of [null, 0, EMPLOYER_TERMS_AUTO_SEND_VERSION - 0.5, Number.NaN])
      expect(inAppTermsMode(v)).toBe('one_click');
  });
});
