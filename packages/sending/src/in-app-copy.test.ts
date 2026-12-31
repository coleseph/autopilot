import type { FillOp, FillPlan, FormField, FormSchema } from '@autopilot/ats-core';
import { describe, expect, it } from 'vitest';
import { asksForResume, copyFromPlan, type CopySender } from './in-app-copy.js';

type Base = 'signature' | 'label' | 'sensitivity' | 'source' | 'factIds';
type Without<T> = T extends FillOp ? Omit<T, Base> : never;
type Kind = Without<FillOp>;

const VERSION = '00000000-0000-4000-8000-000000000001';

const field = (key: string, over: Partial<FormField> = {}): FormField => ({
  key: `custom_${key}`,
  signature: `sig:${key}`,
  label: `Label ${key}`,
  family: 'text',
  answerType: 'text',
  options: [],
  required: false,
  section: 'custom',
  sensitivity: 'S1',
  ...over,
});
const form = (...fields: FormField[]): FormSchema => ({
  version: 1,
  ats: 'autopilot',
  source: 'native',
  fields,
});
const op = (key: string, body: Kind & { sensitivity?: FillOp['sensitivity'] }): FillOp => ({
  signature: `sig:${key}`,
  label: `Label ${key}`,
  sensitivity: 'S1',
  source: 'user_answer',
  factIds: [],
  ...body,
});
const planOf = (...ops: FillOp[]): FillPlan => ({
  version: 1,
  ats: 'autopilot',
  ops,
  needsYou: [],
  skipped: [],
  complete: true,
});
const sender: CopySender = {
  name: 'Ada Lovelace',
  email: 'account@example.test',
  phone: '+1 555 010 0000',
};
const resume = { fileName: 'resume.pdf', mimeType: 'application/pdf' as const, sizeBytes: 100 };
const attach = op('cv', {
  kind: 'attach',
  file: { fileId: 'f', name: 'old upload.docx', mimeType: 'application/pdf', size: 5 },
});
const cvField = field('cv', { knownIntent: 'resume', answerType: 'file' });

const make = (fields: FormField[], ops: FillOp[], over: Partial<CopySender> = {}, file = resume) =>
  copyFromPlan({
    schema: form(...fields),
    formVersionId: VERSION,
    plan: planOf(...ops),
    sender: { ...sender, ...over },
    resume: file,
  });

describe('T-969 D6: the copy is built from the reviewed answers', () => {
  it('passes on each kind of answer under its own question, and names what it shared', () => {
    const r = make(
      [field('why'), field('level'), field('tools'), field('agree'), cvField],
      [
        op('why', { kind: 'type', value: 'Because' }),
        op('level', { kind: 'choose', option: 'senior' }),
        op('tools', { kind: 'choose_many', options: ['a', 'b'] }),
        op('agree', { kind: 'check', checked: true }),
        attach,
      ],
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.payload.answers.map((a) => [a.key, a.value])).toEqual([
      ['custom_why', 'Because'],
      ['custom_level', 'senior'],
      ['custom_tools', ['a', 'b']],
      ['custom_agree', true],
    ]);
    expect(r.sharedFields).toEqual([
      'Label why',
      'Label level',
      'Label tools',
      'Label agree',
      'Label cv',
      'resume.pdf',
    ]);
    expect(r.sent).toEqual(new Set(['sig:why', 'sig:level', 'sig:tools', 'sig:agree', 'sig:cv']));
    // The file is the one we rendered; the name of the old upload is nowhere.
    expect(r.payload.resume).toEqual(resume);
    expect(JSON.stringify(r)).not.toContain('old upload');
  });

  it('takes the contact line from the form first, and from the account when the form has none', () => {
    const contact = [
      field('mail', { knownIntent: 'email' }),
      field('tel', { knownIntent: 'phone' }),
    ];
    const own = make(contact, [
      op('mail', { kind: 'type', value: 'mine@example.test' }),
      op('tel', { kind: 'type', value: '555 010 1111' }),
    ]);
    expect(own).toMatchObject({
      payload: { candidate: { email: 'mine@example.test', phone: '555 010 1111' } },
    });
    expect(make(contact, [])).toMatchObject({
      payload: { candidate: { email: 'account@example.test', phone: '+1 555 010 0000' } },
    });
  });

  it('leaves a phone number of another shape out of the contact line, but keeps the answer', () => {
    const r = make(
      [field('tel', { knownIntent: 'phone' })],
      [op('tel', { kind: 'type', value: 'ask me by mail' })],
    );
    expect(r).toMatchObject({
      payload: {
        candidate: { phone: null },
        answers: [{ key: 'custom_tel', value: 'ask me by mail' }],
      },
    });
  });

  it('puts the cover letter in its own place and does not repeat it among the answers', () => {
    const r = make(
      [field('letter', { knownIntent: 'cover_letter_template' })],
      [op('letter', { kind: 'type', value: 'Dear team' })],
    );
    expect(r).toMatchObject({ ok: true, payload: { coverText: 'Dear team', answers: [] } });
  });

  it('sends no resume when the form did not ask for one', () => {
    const r = make([field('why')], [op('why', { kind: 'type', value: 'x' })]);
    expect(r).toMatchObject({ ok: true, payload: { resume: null }, sharedFields: ['Label why'] });
    expect(asksForResume(form(field('why')))).toBe(false);
    expect(asksForResume(form(field('why'), cvField))).toBe(true);
  });
});

describe('T-969: the copy is refused rather than sent with something missing or something extra', () => {
  it('refuses a self-ID answer by its section and by its class, whatever its key says', () => {
    const answer = (sensitivity: 'S1' | 'S3') =>
      op('why', { kind: 'choose', option: 'yes', sensitivity });
    for (const section of ['eeoc', 'demographic'] as const)
      expect(make([field('why', { section })], [answer('S1')])).toEqual({
        ok: false,
        reason: 'self_id_answer',
      });
    expect(make([field('why')], [answer('S3')])).toEqual({ ok: false, reason: 'self_id_answer' });
  });

  it('refuses an answer to a question the form does not have', () => {
    expect(make([field('why')], [op('other', { kind: 'type', value: 'x' })])).toEqual({
      ok: false,
      reason: 'unknown_field',
    });
  });

  it('refuses any file but the resume, and a resume we did not render', () => {
    const portfolio = [field('cv', { knownIntent: 'portfolio', answerType: 'file' })];
    expect(make(portfolio, [attach])).toEqual({ ok: false, reason: 'file_question' });
    const none = copyFromPlan({
      schema: form(cvField),
      formVersionId: VERSION,
      plan: planOf(attach),
      sender,
      resume: null,
    });
    expect(none).toEqual({ ok: false, reason: 'file_question' });
  });

  it('refuses when nobody could answer the person', () => {
    expect(make([field('why')], [], { email: null })).toEqual({
      ok: false,
      reason: 'no_contact_email',
    });
  });

  it('refuses two answers to one question', () => {
    const twice = op('why', { kind: 'type', value: 'x' });
    expect(make([field('why')], [twice, twice])).toEqual({ ok: false, reason: 'duplicate_answer' });
  });

  it('refuses a contact address the closed shape does not take', () => {
    expect(make([field('why')], [], { email: 'not an address' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });
});
