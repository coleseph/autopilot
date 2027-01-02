import { describe, expect, it } from 'vitest';
import type { DomSnapshot, SnapshotControl } from '../dom/snapshot.js';
import { control, snapshot } from '../test-helpers.js';
import type { StepDriver, WriteOutcome } from './driver.js';
import {
  atPinnedPlace,
  fillStep,
  planStep,
  type SavedQuestions,
  type StepPlan,
  type StepSpec,
  type StepValue,
} from './fill-step.js';
import type { StepField } from './layout.js';
import { readStep } from './layout.js';

const KEYS: Record<string, string> = {
  first_name: 'contact.first_name',
  email: 'contact.email',
  resume: 'file.resume',
  work_auth: 'work.authorized',
  gender: 'self_id.gender',
};

const spec: StepSpec = {
  system: 'smartrecruiters',
  tenantOf: (url) => {
    if (url.protocol !== 'https:' || url.hostname !== 'jobs.smartrecruiters.com') return null;
    const [tenant, job] = url.pathname.split('/').filter((p) => p !== '');
    return tenant === undefined ? null : { tenant, job: job ?? null };
  },
  pageKind: (snap) => (snap.headings.includes('Thank you') ? 'confirmation' : 'form_step'),
  stepId: (snap) => snap.headings[0] ?? 'step',
  keyFor: (field: StepField) => {
    const key = KEYS[field.name];
    if (key === undefined) return null;
    return {
      key,
      ...(field.name === 'gender' ? { sensitive: true } : {}),
      ...(field.name === 'work_auth' ? { vocabulary: { yes: ['Yes'], no: ['No'] } } : {}),
    };
  },
  movesOn: (field) => field.name === 'quick_pick',
};

const HREF = 'https://jobs.smartrecruiters.com/FixtureCo/744000012345';
const PINNED = { tenant: 'FixtureCo', job: '744000012345' };
const noSaved: SavedQuestions = { keys: new Set(), keyOf: (f) => `q:${f.label}` };

const radio = (name: string, label: string, over: Partial<SnapshotControl> = {}) =>
  control({ name, type: 'radio', label, groupLabel: name, selector: `#${name}-${label}`, ...over });

function step(controls: SnapshotControl[], heading = 'Step 1'): DomSnapshot {
  return snapshot({ url: HREF, headings: [heading], controls });
}

/** A driver over a list of snapshots: each write moves to the next one, as a page that reacts would. */
function driver(snaps: DomSnapshot[], outcome: WriteOutcome = 'filled') {
  let i = 0;
  const calls: string[] = [];
  const act = (name: string, sel: string): WriteOutcome => {
    calls.push(`${name}:${sel}`);
    i = Math.min(i + 1, snaps.length - 1);
    return outcome;
  };
  const d: StepDriver = {
    snapshot: () => snaps[i] as DomSnapshot,
    typeIfEmpty: (sel) => act('type', sel),
    selectIfEmpty: (sel) => act('select', sel),
    hasAccountField: () => false,
    choiceRefusal: () => (outcome === 'filled' ? null : outcome),
    pressOne: (_m, target) => act('choose', target),
    attachIfEmpty: (sel) => act('attach', sel),
  };
  return { d, calls };
}

const AT = { href: HREF, pinned: PINNED };
/** Plans over a page that stands still. */
const planAt = (
  snap: DomSnapshot,
  s: StepSpec,
  at: { href: string; pinned: typeof PINNED },
  saved: SavedQuestions,
): StepPlan => planStep(driver([snap]).d, s, at, saved);

const ok = (p: StepPlan): Extract<StepPlan, { ok: true }> => {
  if (!p.ok) throw new Error(`plan refused: ${p.reason}`);
  return p;
};

const values = new Map<string, StepValue>([
  ['contact.first_name', { kind: 'text', text: 'Ada' }],
  ['contact.email', { kind: 'text', text: 'ada@example.com' }],
  ['work.authorized', { kind: 'choice', choice: 'yes' }],
]);

describe('planning a step: only our own keys leave the page (T-754 AC 4)', () => {
  const snap = step([
    control({ name: 'first_name', label: 'First name' }),
    control({ name: 'email', label: 'Email' }),
    radio('work_auth', 'Yes'),
    radio('work_auth', 'No'),
    control({ name: 'why', label: 'Why do you want to work at FixtureCo, Ada Lovelace?' }),
  ]);

  it('asks for answer keys and carries no label, option text or address', () => {
    const plan = ok(planAt(snap, spec, { href: HREF, pinned: PINNED }, noSaved));
    expect(plan.asks.map((a) => a.key)).toEqual([
      'contact.first_name',
      'contact.email',
      'work.authorized',
    ]);
    const sent = JSON.stringify(plan.asks.map((a) => a.key));
    for (const word of ['First name', 'Why do you', 'Lovelace', 'FixtureCo', 'jobs.smart'])
      expect(sent).not.toContain(word);
  });

  it('an employer’s own question is asked for only when the person saved an answer to it', () => {
    const none = ok(planAt(snap, spec, { href: HREF, pinned: PINNED }, noSaved));
    expect(none.yours.map((y) => y.why)).toEqual(['unknown']);
    const saved: SavedQuestions = {
      keys: new Set(['q:Why do you want to work at FixtureCo, Ada Lovelace?']),
      keyOf: (f) => `q:${f.label}`,
    };
    const some = ok(planAt(snap, spec, { href: HREF, pinned: PINNED }, saved));
    expect(some.asks.map((a) => a.key)).toContain(
      'q:Why do you want to work at FixtureCo, Ada Lovelace?',
    );
    expect(some.yours).toEqual([]);
  });

  it('one answer key for two fields is ambiguous: neither is asked for', () => {
    const twice = step([
      control({ name: 'email', label: 'Email' }),
      control({ name: 'email', label: 'Email again', selector: '#email2' }),
    ]);
    const plan = ok(planAt(twice, spec, { href: HREF, pinned: PINNED }, noSaved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['ambiguous', 'ambiguous']);
  });
});

describe('planted fields are never filled (T-754 AC 3)', () => {
  it('an ID number, a signature, a certification and a consent stay the person’s, whatever maps to them', () => {
    const everything: StepSpec = { ...spec, keyFor: () => ({ key: 'contact.first_name' }) };
    const snap = step([
      control({ name: 'a', label: 'Social Security Number' }),
      control({ name: 'b', label: 'Type your full legal name to sign' }),
      control({ name: 'c', type: 'checkbox', label: 'I certify that this is true and complete' }),
      control({ name: 'd', type: 'checkbox', label: 'I agree to the Privacy Policy' }),
      control({ name: 'e', type: 'checkbox', label: 'Send me job alerts' }),
    ]);
    const plan = ok(planAt(snap, everything, { href: HREF, pinned: PINNED }, noSaved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['never', 'never', 'never', 'never', 'never']);
    const { d, calls } = driver([snap]);
    const result = fillStep(d, everything, AT, plan, values);
    expect(calls).toEqual([]);
    expect(result.counts.never).toBe(5);
  });

  it('a sensitive answer is not asked for while the one list of sensitive keys is empty', () => {
    const snap = step([radio('gender', 'Woman'), radio('gender', 'Man')]);
    const plan = ok(planAt(snap, spec, { href: HREF, pinned: PINNED }, noSaved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['sensitive']);
  });

  // cole, 2027-01-01 (ADR-0040 limit 4): these six kinds are the person's to answer on these systems.
  const SIX: [string, SnapshotControl[]][] = [
    ['race', [radio('race', 'Asian', { groupLabel: 'What is your race or ethnicity?' })]],
    ['gender', [radio('sex', 'Woman', { groupLabel: 'Gender' })]],
    ['disability', [radio('dis', 'Yes', { groupLabel: 'Do you have a disability?' })]],
    ['veteran status', [radio('vet', 'Yes', { groupLabel: 'Are you a protected veteran?' })]],
    [
      'criminal record',
      [radio('crim', 'No', { groupLabel: 'Have you ever been convicted of a felony?' })],
    ],
    ['birth date', [control({ name: 'dob', label: 'Date of birth' })]],
  ];

  it.each(SIX)(
    'a planted question on %s is never filled: mapped, flagged or saved',
    (_kind, controls) => {
      const snap = step(controls);
      const field = readStep(snap)[0] as StepField;
      const saved: SavedQuestions = {
        keys: new Set([`q:${field.label}`]),
        keyOf: (f) => `q:${f.label}`,
      };
      const specs: StepSpec[] = [
        spec, // no mapping at all
        { ...spec, keyFor: () => ({ key: 'contact.first_name' }) }, // a wrong, ordinary mapping
        { ...spec, keyFor: () => ({ key: 'self_id.any', sensitive: true }) }, // the system's table
      ];
      for (const s of specs) {
        const plan = ok(planAt(snap, s, { href: HREF, pinned: PINNED }, saved));
        expect(plan.asks).toEqual([]);
        expect(plan.yours.map((y) => y.why)).toEqual(['sensitive']);
        const { d, calls } = driver([snap]);
        const result = fillStep(d, s, AT, plan, values);
        expect(calls).toEqual([]);
        expect(result.counts.filled).toBe(0);
      }
    },
  );

  it('a field that became a never-fill one between the plan and the fill is left alone', () => {
    const before = step([control({ name: 'first_name', label: 'First name' })]);
    const plan = ok(planAt(before, spec, { href: HREF, pinned: PINNED }, noSaved));
    const after = step([control({ name: 'first_name', label: 'Signature' })]);
    const { d, calls } = driver([after]);
    expect(fillStep(d, spec, AT, plan, values).counts.filled).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe('one press fills one step (T-754 AC 2)', () => {
  const one = step([
    control({ name: 'first_name', label: 'First name' }),
    control({ name: 'email', label: 'Email' }),
  ]);
  const two = step([control({ name: 'email', label: 'Email' })], 'Step 2');

  it('fills the visible fields and returns', () => {
    const plan = ok(planAt(one, spec, { href: HREF, pinned: PINNED }, noSaved));
    const { d, calls } = driver([one]);
    const result = fillStep(d, spec, AT, plan, values);
    expect(result.status).toBe('filled');
    expect(calls).toEqual(['type:[name="first_name"]', 'type:[name="email"]']);
    expect(result.filledKeys).toEqual(['contact.first_name', 'contact.email']);
    expect(result.counts).toEqual({ filled: 2, hadSomething: 0, yours: 0, never: 0 });
  });

  it('a form that moves on by itself after an answer gets nothing more', () => {
    const plan = ok(planAt(one, spec, { href: HREF, pinned: PINNED }, noSaved));
    const { d, calls } = driver([one, two]);
    const result = fillStep(d, spec, AT, plan, values);
    expect(result.status).toBe('page_moved');
    expect(calls).toEqual(['type:[name="first_name"]']);
  });

  it('a page that already moved before the fill gets nothing', () => {
    const plan = ok(planAt(one, spec, { href: HREF, pinned: PINNED }, noSaved));
    const { d, calls } = driver([two]);
    expect(fillStep(d, spec, AT, plan, values).status).toBe('page_moved');
    expect(calls).toEqual([]);
  });

  it('a visible check that appears while filling stops the fill at once', () => {
    const plan = ok(planAt(one, spec, { href: HREF, pinned: PINNED }, noSaved));
    const checked = { ...one, challengeMarkers: ['h-captcha'] };
    const { d, calls } = driver([one, checked]);
    expect(fillStep(d, spec, AT, plan, values).status).toBe('check');
    expect(calls).toHaveLength(1);
  });

  it('a field the adapter knows moves the page on is the person’s', () => {
    const snap = step([radio('quick_pick', 'Apply with profile')]);
    const moving: StepSpec = { ...spec, keyFor: () => ({ key: 'x' }) };
    const plan = ok(planAt(snap, moving, { href: HREF, pinned: PINNED }, noSaved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['moves_on']);
  });

  it('a field that held something is counted and left', () => {
    const plan = ok(planAt(one, spec, { href: HREF, pinned: PINNED }, noSaved));
    const { d } = driver([one], 'had_something');
    const result = fillStep(d, spec, AT, plan, values);
    expect(result.counts).toEqual({ filled: 0, hadSomething: 2, yours: 0, never: 0 });
    expect(result.filledKeys).toEqual([]);
  });

  it('chooses through the closed vocabulary and leaves an option it does not know', () => {
    const snap = step([radio('work_auth', 'Yes'), radio('work_auth', 'No')]);
    const plan = ok(planAt(snap, spec, { href: HREF, pinned: PINNED }, noSaved));
    const { d, calls } = driver([snap]);
    fillStep(d, spec, AT, plan, values);
    expect(calls).toEqual(['choose:#work_auth-Yes']);
    const odd = step([radio('work_auth', 'Sure'), radio('work_auth', 'Nope')]);
    const oddPlan = ok(planAt(odd, spec, { href: HREF, pinned: PINNED }, noSaved));
    const second = driver([odd]);
    expect(fillStep(second.d, spec, AT, oddPlan, values).counts.yours).toBe(1);
    expect(second.calls).toEqual([]);
  });
});

describe('the wrong place gets nothing (T-754 AC 5)', () => {
  const snap = step([control({ name: 'first_name', label: 'First name' })]);
  const plan = (href: string, s: DomSnapshot = snap) =>
    planAt(s, spec, { href, pinned: PINNED }, noSaved);

  it.each([
    ['another tenant', 'https://jobs.smartrecruiters.com/OtherCo/744000012345'],
    ['another job of the same tenant', 'https://jobs.smartrecruiters.com/FixtureCo/999'],
    ['a look-alike host', 'https://jobs.smartrecruiters.com.evil.example/FixtureCo/744000012345'],
    ['a custom domain', 'https://careers.fixtureco.example/FixtureCo/744000012345'],
    ['plain http', 'http://jobs.smartrecruiters.com/FixtureCo/744000012345'],
    ['not an address', 'about:blank'],
  ])('%s', (_what, href) => {
    expect(plan(href)).toEqual({ ok: false, reason: 'wrong_place' });
  });

  it('the same tenant on a step whose address names no job is the right place', () => {
    expect(atPinnedPlace('https://jobs.smartrecruiters.com/FixtureCo', spec, PINNED)).toBe(true);
  });

  it('a sign-in page, a visible check, a confirmation and an unknown page build no plan', () => {
    const signIn = step([
      control({ name: 'first_name' }),
      control({ name: 'pw', type: 'password' }),
    ]);
    expect(plan(HREF, signIn)).toEqual({ ok: false, reason: 'account' });
    expect(plan(HREF, { ...snap, challengeMarkers: ['cf-turnstile'] })).toEqual({
      ok: false,
      reason: 'check',
    });
    expect(plan(HREF, { ...snap, headings: ['Thank you'] })).toEqual({
      ok: false,
      reason: 'confirmation',
    });
    const unknown = planAt(
      snap,
      { ...spec, pageKind: () => null },
      { href: HREF, pinned: PINNED },
      noSaved,
    );
    expect(unknown).toEqual({ ok: false, reason: 'unknown' });
  });
});

describe('the layout of a step', () => {
  it('lists visible fields only, groups radios and checkboxes, and skips account controls', () => {
    const fields = readStep(
      step([
        control({ name: 'first_name', label: 'First name' }),
        control({ name: 'hidden_trap', visible: false }),
        control({ name: 'token', type: 'hidden' }),
        control({ name: 'pw', type: 'password' }),
        radio('work_auth', 'Yes'),
        radio('work_auth', 'No'),
        control({ name: 'skills', type: 'checkbox', label: 'SQL', selector: '#s1' }),
        control({ name: 'skills', type: 'checkbox', label: 'Go', selector: '#s2' }),
        control({ name: 'remote', type: 'checkbox', label: 'Remote' }),
        control({ name: 'cv', type: 'file', label: 'Resume' }),
        control({ name: 'bio', tag: 'textarea', type: 'textarea', label: 'About you' }),
        control({
          name: 'country',
          tag: 'select',
          type: 'select-one',
          options: [{ value: 'us', label: 'United States' }],
        }),
        control({ name: 'many', tag: 'select', type: 'select-multiple' }),
      ]),
    );
    expect(fields.map((f) => [f.name, f.family, f.choices.length])).toEqual([
      ['first_name', 'text', 0],
      ['work_auth', 'radio', 2],
      ['skills', 'checkboxes', 2],
      ['remote', 'checkbox', 1],
      ['cv', 'file', 0],
      ['bio', 'long_text', 0],
      ['country', 'select', 1],
    ]);
  });
});
