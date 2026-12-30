/**
 * T-954 AC 3: the run goes on past a passive check only when both the caller and the gate say
 * so, and an interactive check (or a passive one turning visible) ends the attempt in needs_you
 * before or after the click, with nothing more done on the page and no second click.
 */
import { describe, expect, it } from 'vitest';
import type { DomSnapshot } from '../dom/snapshot.js';
import type { BrowserDriver } from '../driver/types.js';
import type { FormField, FormSchema } from '../form/schema.js';
import { createSubmitGate } from '../guard/submit-gate.js';
import type { FillPlan } from '../plan/types.js';
import { control, snapshot } from '../test-helpers.js';
import { executeFillPlan } from './execute.js';
import { submitForm, type SubmitSpec } from './submit.js';

const spec: SubmitSpec = {
  parseForm(snap: DomSnapshot): FormSchema {
    const fields: FormField[] = snap.controls.map((c) => ({
      key: c.name,
      signature: c.name,
      label: c.label,
      family: 'text',
      answerType: 'text',
      options: [],
      required: c.required,
      section: 'custom',
      sensitivity: 'S1',
      locator: { selector: c.selector, visible: c.visible },
    }));
    return { version: 1, ats: 'greenhouse', source: 'dom', fields };
  },
  nextStep: () => null,
  submitButton: (snap) => snap.buttons.find((b) => b.type === 'submit')?.selector ?? null,
  isConfirmation: (snap) => snap.headings.includes('Thank you for applying.'),
};

/** Every snapshot() call moves to the next page state; the last one repeats. */
function sequenced(snaps: DomSnapshot[]) {
  const calls: { method: string; args: unknown[] }[] = [];
  let i = 0;
  const act =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return Promise.resolve();
    };
  const driver: BrowserDriver = {
    runtime: 'playwright',
    snapshot: () => Promise.resolve(snaps[Math.min(i++, snaps.length - 1)] as DomSnapshot),
    typeText: act('typeText'),
    selectOption: act('selectOption'),
    setChecked: act('setChecked'),
    setFile: act('setFile'),
    click: act('click'),
    screenshot: () => Promise.resolve(null),
  };
  return { driver, calls, snapshots: () => i };
}

const quiet = { info: () => undefined, warn: () => undefined };
const gateWith = (open: boolean) =>
  createSubmitGate({
    autoKilled: () => Promise.resolve(false),
    approvalCheck: () => Promise.resolve({ covered: true }),
    laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'p1' }),
    deployment: { env: 'test', isProd: false, reasons: ['test'] },
    passiveChecksOpen: () => Promise.resolve(open),
    logger: quiet,
  });

const submitBtn = {
  selector: '#submit',
  text: 'Submit',
  type: 'submit',
  visible: true,
  markers: [],
};
const token = control({
  name: 'g-recaptcha-response',
  id: 'g-recaptcha-response',
  tag: 'textarea',
  type: 'textarea',
  visible: false,
});
const PASSIVE_PARTS = { challengeMarkers: ['grecaptcha-badge', 'g-recaptcha'] };
const passiveForm = snapshot({
  ...PASSIVE_PARTS,
  controls: [control({ name: 'first_name', empty: false }), token],
  buttons: [submitBtn],
});
const shownChallenge = (base: DomSnapshot) =>
  snapshot({
    ...base,
    frames: [
      {
        src: 'https://www.google.com/recaptcha/api2/bframe',
        title: 'recaptcha challenge expires in two minutes',
        visible: true,
        within: [],
      },
    ],
  });
const done = snapshot({
  ...PASSIVE_PARTS,
  controls: [token],
  headings: ['Thank you for applying.'],
});
const input = { applicationId: 'a1', traceId: 't' };

describe('T-954 AC 3: passive checks in the submit run', () => {
  it('both open: clicks submit once past a passive check, touching nothing else', async () => {
    const { driver, calls } = sequenced([passiveForm, passiveForm, done]);
    const r = await submitForm(driver, gateWith(true), spec, { ...input, passiveChecksOpen: true });
    expect(r).toEqual({ status: 'submitted', mode: 'fixture', policyVersion: 'p1' });
    expect(calls).toEqual([{ method: 'click', args: ['#submit'] }]);
  });

  it.each([
    ['the gate is closed', false, true],
    ['the caller did not ask', true, false],
    ['neither', false, false],
  ])('needs_you with no action when %s', async (_n, gateOpen, asked) => {
    const { driver, calls } = sequenced([passiveForm, done]);
    const r = await submitForm(driver, gateWith(gateOpen), spec, {
      ...input,
      passiveChecksOpen: asked,
    });
    expect(r).toMatchObject({ status: 'needs_you', afterSubmit: false });
    expect(calls).toEqual([]);
  });

  it('a passive check that turns visible before the click: needs_you, no click', async () => {
    const { driver, calls } = sequenced([passiveForm, shownChallenge(passiveForm), done]);
    const r = await submitForm(driver, gateWith(true), spec, { ...input, passiveChecksOpen: true });
    expect(r).toMatchObject({ status: 'needs_you', afterSubmit: false });
    if (r.status === 'needs_you') expect(r.challenges.map((c) => c.class)).toEqual(['interactive']);
    expect(calls).toEqual([]);
  });

  it('a passive check that turns visible after the click: needs_you, one click only', async () => {
    const after = shownChallenge(passiveForm);
    const { driver, calls } = sequenced([passiveForm, passiveForm, after]);
    const r = await submitForm(driver, gateWith(true), spec, { ...input, passiveChecksOpen: true });
    expect(r).toMatchObject({ status: 'needs_you', afterSubmit: true });
    expect(calls).toEqual([{ method: 'click', args: ['#submit'] }]);
    // A retry on the same page does nothing: the check now stops the run before any action.
    const again = await submitForm(driver, gateWith(true), spec, {
      ...input,
      passiveChecksOpen: true,
    });
    expect(again).toMatchObject({ status: 'needs_you', afterSubmit: false });
    const plan: FillPlan = {
      version: 1,
      ats: 'greenhouse',
      ops: [
        {
          kind: 'type',
          signature: 'first_name',
          label: 'First name',
          value: 'Ada',
          sensitivity: 'S1',
          source: 'account',
          factIds: [],
        },
      ],
      needsYou: [],
      skipped: [],
      complete: true,
    };
    const fill = await executeFillPlan(driver, plan, spec, {
      traceId: 't',
      loadFile: () => Promise.reject(new Error('no files')),
      passiveChecksOpen: true,
    });
    expect(fill.status).toBe('needs_you');
    expect(calls).toEqual([{ method: 'click', args: ['#submit'] }]);
  });

  it('an interactive check is never passed, whatever the switches say', async () => {
    const { driver, calls } = sequenced([shownChallenge(passiveForm), done]);
    const r = await submitForm(driver, gateWith(true), spec, { ...input, passiveChecksOpen: true });
    expect(r).toMatchObject({ status: 'needs_you', afterSubmit: false });
    expect(calls).toEqual([]);
  });
});

describe('fill past a passive check (T-954)', () => {
  const plan: FillPlan = {
    version: 1,
    ats: 'greenhouse',
    ops: [
      {
        kind: 'type',
        signature: 'first_name',
        label: 'First name',
        value: 'Ada',
        sensitivity: 'S1',
        source: 'account',
        factIds: [],
      },
    ],
    needsYou: [],
    skipped: [],
    complete: true,
  };
  const page = snapshot({ ...PASSIVE_PARTS, controls: [control({ name: 'first_name' }), token] });
  const deps = { traceId: 't', loadFile: () => Promise.reject(new Error('no files')) };

  it('T-954 AC 2: closed by default, the fill stops before any action as today', async () => {
    const { driver, calls } = sequenced([page]);
    expect((await executeFillPlan(driver, plan, spec, deps)).status).toBe('needs_you');
    expect(calls).toEqual([]);
  });

  it('open, it fills the form and never touches the token field', async () => {
    const { driver, calls } = sequenced([page]);
    const r = await executeFillPlan(driver, plan, spec, { ...deps, passiveChecksOpen: true });
    expect(r.status).toBe('filled');
    expect(calls.map((c) => c.method)).toEqual(['typeText']);
    expect(JSON.stringify(calls)).not.toContain('g-recaptcha-response');
  });
});
