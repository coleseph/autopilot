import { describe, expect, it } from 'vitest';
import type { DomSnapshot } from '../dom/snapshot.js';
import { createSubmitGate } from '../guard/submit-gate.js';
import type { FormField, FormSchema } from '../form/schema.js';
import type { FillOp, FillPlan } from '../plan/types.js';
import { control, fakeDriver, snapshot } from '../test-helpers.js';
import { executeFillPlan, maskSelectors } from './execute.js';
import { submitForm, type SubmitSpec } from './submit.js';

/** A toy parser: one field per named control, signature = name. */
const spec: SubmitSpec = {
  parseForm(snap: DomSnapshot): FormSchema {
    const fields: FormField[] = snap.controls.map((c) => ({
      key: c.name,
      signature: c.name,
      label: c.label,
      family: c.type === 'checkbox' ? 'boolean' : 'text',
      answerType: 'text',
      options: [],
      required: c.required,
      section: c.name.startsWith('eeo') ? 'eeoc' : 'custom',
      sensitivity: c.name.startsWith('eeo') ? 'S3' : 'S1',
      locator: { selector: c.selector, visible: c.visible },
    }));
    return { version: 1, ats: 'greenhouse', source: 'dom', fields };
  },
  nextStep: (snap) =>
    snap.buttons.find((b) => b.visible && b.markers.includes('data-step-next'))?.selector ?? null,
  submitButton: (snap) => snap.buttons.find((b) => b.type === 'submit')?.selector ?? null,
  isConfirmation: (snap) => snap.headings.includes('Thank you for applying.'),
};

const op = (signature: string, value = 'v', sensitivity: FillOp['sensitivity'] = 'S1'): FillOp => ({
  kind: 'type',
  signature,
  label: signature,
  value,
  sensitivity,
  source: 'account',
  factIds: [],
});
const plan = (...ops: FillOp[]): FillPlan => ({
  version: 1,
  ats: 'greenhouse',
  ops,
  needsYou: [],
  skipped: [],
  complete: true,
});
const deps = { traceId: 't', loadFile: () => Promise.reject(new Error('no files')) };

describe('executeFillPlan', () => {
  it('fills only the fields named in the plan', async () => {
    const { driver, calls } = fakeDriver([
      snapshot({ controls: [control({ name: 'a' }), control({ name: 'b' })] }),
    ]);
    const r = await executeFillPlan(driver, plan(op('a', 'x')), spec, deps);
    expect(r.status).toBe('filled');
    expect(calls).toEqual([{ method: 'typeText', args: ['[name="a"]', 'x'] }]);
  });

  it('does nothing at all when a challenge is on the page', async () => {
    const { driver, calls } = fakeDriver([
      snapshot({ controls: [control({ name: 'a' })], challengeMarkers: ['grecaptcha-badge'] }),
    ]);
    const r = await executeFillPlan(driver, plan(op('a')), spec, { ...deps, screenshots: true });
    expect(r.status).toBe('needs_you');
    expect(calls).toEqual([]);
  });

  it('stops as soon as a challenge appears in reaction to input', async () => {
    const form = snapshot({ controls: [control({ name: 'a' }), control({ name: 'b' })] });
    const { driver, calls } = fakeDriver(
      [form, { ...form, challengeMarkers: ['cf-turnstile'] }],
      ['typeText'],
    );
    const r = await executeFillPlan(driver, plan(op('a'), op('b')), spec, deps);
    expect(r.status).toBe('needs_you');
    expect(calls.map((c) => c.method)).toEqual(['typeText']);
  });

  it('never fills a hidden field, and reports it', async () => {
    const { driver, calls } = fakeDriver([
      snapshot({ controls: [control({ name: 'hp', visible: false })] }),
    ]);
    const r = await executeFillPlan(driver, plan(op('hp')), spec, deps);
    expect(calls).toEqual([]);
    expect(r.status === 'partial' && r.issues[0]?.reason).toBe('hidden_field');
  });

  it('never fills an ambiguous signature', async () => {
    const { driver, calls } = fakeDriver([
      snapshot({
        controls: [
          control({ name: 'a', selector: '#a1' }),
          control({ name: 'a', selector: '#a2' }),
        ],
      }),
    ]);
    const r = await executeFillPlan(driver, plan(op('a')), spec, deps);
    expect(calls).toEqual([]);
    expect(r.status === 'partial' && r.issues[0]?.reason).toBe('ambiguous_field');
  });

  it('walks multi-step forms through the next button', async () => {
    const next = {
      selector: '#next',
      text: 'Next',
      type: 'button',
      visible: true,
      markers: ['data-step-next'],
    };
    const step1 = snapshot({
      controls: [control({ name: 'a' }), control({ name: 'b', visible: false })],
      buttons: [next],
    });
    const step2 = snapshot({
      controls: [control({ name: 'a', visible: false }), control({ name: 'b' })],
    });
    const { driver, calls } = fakeDriver([step1, step2]);
    const r = await executeFillPlan(driver, plan(op('a'), op('b')), spec, deps);
    expect(r.status).toBe('filled');
    expect(calls.map((c) => c.method)).toEqual(['typeText', 'click', 'typeText']);
  });

  it('masks S3 fields and S2/S3 ops in screenshots, and keeps values out of the trace', async () => {
    const snap = snapshot({
      controls: [
        control({ name: 'eeo_gender', selector: '#g' }),
        control({ name: 'why', selector: '#w' }),
        control({ name: 'a', selector: '#a' }),
      ],
    });
    const p = plan(
      op('eeo_gender', 'SECRET-S3', 'S3'),
      op('why', 'SECRET-S2', 'S2'),
      op('a', 'plain'),
    );
    const { driver, calls } = fakeDriver([snap]);
    const r = await executeFillPlan(driver, p, spec, { ...deps, screenshots: true });
    const masks = calls.filter((c) => c.method === 'screenshot').map((c) => c.args[0]);
    expect(masks).toHaveLength(2);
    expect(masks[0]).toEqual(expect.arrayContaining(['#g', '#w']));
    expect(masks[0]).not.toContain('#a');
    expect(JSON.stringify(r.trace)).not.toMatch(/SECRET|plain/);
    expect(maskSelectors(spec.parseForm(snap))).toEqual(['#g']);
  });
});

describe('submitForm', () => {
  const quiet = { info: () => undefined, warn: () => undefined };
  const gateFor = (lane: 'auto' | 'one_tap') =>
    createSubmitGate({
      approvalCheck: () => Promise.resolve({ covered: true }),
      autoKilled: () => Promise.resolve(false),
      laneRecheck: () => Promise.resolve({ lane, policyVersion: 'p1' }),
      deployment: { env: 'test', isProd: false, reasons: ['test'] },
      logger: quiet,
    });
  const submitBtn = {
    selector: '#submit',
    text: 'Submit application',
    type: 'submit',
    visible: true,
    markers: [],
  };
  const form = snapshot({ controls: [control({ name: 'a', empty: false })], buttons: [submitBtn] });
  const done = snapshot({ headings: ['Thank you for applying.'] });

  it('submits on a fixture host when the lane re-check says auto', async () => {
    const { driver, calls } = fakeDriver([form, done]);
    const r = await submitForm(driver, gateFor('auto'), spec, {
      applicationId: 'a1',
      traceId: 't',
    });
    expect(r).toEqual({ status: 'submitted', mode: 'fixture', policyVersion: 'p1' });
    expect(calls).toEqual([{ method: 'click', args: ['#submit'] }]);
  });

  it('never clicks submit in One-tap', async () => {
    const { driver, calls } = fakeDriver([form, done]);
    const r = await submitForm(driver, gateFor('one_tap'), spec, {
      applicationId: 'a1',
      traceId: 't',
    });
    expect(r).toMatchObject({ status: 'refused', reason: 'lane_not_auto' });
    expect(calls).toEqual([]);
  });

  it('never submits to a real host outside prod', async () => {
    const { driver, calls } = fakeDriver([
      { ...form, url: 'https://boards.greenhouse.io/acme/jobs/1' },
      done,
    ]);
    const r = await submitForm(driver, gateFor('auto'), spec, {
      applicationId: 'a1',
      traceId: 't',
    });
    expect(r).toMatchObject({ status: 'refused', reason: 'non_prod_environment' });
    expect(calls).toEqual([]);
  });

  it('stops at a challenge before or after the click', async () => {
    const before = fakeDriver([{ ...form, challengeMarkers: ['h-captcha'] }]);
    expect(
      await submitForm(before.driver, gateFor('auto'), spec, { applicationId: 'a', traceId: 't' }),
    ).toMatchObject({ status: 'needs_you', afterSubmit: false });
    expect(before.calls).toEqual([]);
    const after = fakeDriver([form, snapshot({ headings: ['Verify your email address'] })]);
    expect(
      await submitForm(after.driver, gateFor('auto'), spec, { applicationId: 'a', traceId: 't' }),
    ).toMatchObject({ status: 'needs_you', afterSubmit: true });
  });

  it('does not submit with a required field empty', async () => {
    const { driver, calls } = fakeDriver([
      snapshot({ controls: [control({ name: 'a', required: true })], buttons: [submitBtn] }),
    ]);
    const r = await submitForm(driver, gateFor('auto'), spec, { applicationId: 'a', traceId: 't' });
    expect(r).toMatchObject({ status: 'not_ready' });
    expect(calls).toEqual([]);
  });
});
