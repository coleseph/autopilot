/**
 * What the Security review of part 1 asked for (PR #1014): the field is compared with the plan before
 * every write, choices are read, sensitive questions are screened by their own words, the address
 * comes first, and choices are pressed one at a time.
 */
import { describe, expect, it } from 'vitest';
import type { DomSnapshot, SnapshotControl } from '../dom/snapshot.js';
import { control, snapshot } from '../test-helpers.js';
import type { StepDriver, WriteOutcome } from './driver.js';
import {
  fillStep,
  planStep,
  type SavedQuestions,
  type StepPlan,
  type StepSpec,
  type StepValue,
} from './fill-step.js';
import type { StepField } from './layout.js';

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

describe('Security review of part 1 (T-754 AC 3, AC 4, AC 5)', () => {
  const phone = control({ name: 'phone', label: 'Phone', selector: 'form > input:nth-of-type(2)' });
  const first = control({
    name: 'first_name',
    label: 'First name',
    selector: 'form > input:nth-of-type(1)',
  });
  const phoneSpec: StepSpec = {
    ...spec,
    keyFor: (f) =>
      f.name === 'phone'
        ? { key: 'contact.phone' }
        : f.name === 'passport'
          ? { key: 'contact.phone' }
          : spec.keyFor(f),
  };
  const both = new Map<string, StepValue>([
    ['contact.first_name', { kind: 'text', text: 'Ada' }],
    ['contact.phone', { kind: 'text', text: '555 0100' }],
  ]);

  it('T-754 AC 4: a field that took a planned field\u2019s place after a write gets nothing', () => {
    const before = step([first, phone]);
    // After the first write the page puts another field where the phone field stood.
    const passport = control({
      name: 'extra',
      label: 'Passport number',
      selector: 'form > input:nth-of-type(2)',
    });
    const after = step([first, passport, { ...phone, selector: 'form > input:nth-of-type(3)' }]);
    const plan = ok(planAt(before, phoneSpec, AT, noSaved));
    const { d, calls } = driver([before, after]);
    const result = fillStep(d, phoneSpec, AT, plan, both);
    expect(calls).toEqual(['type:form > input:nth-of-type(1)']);
    expect(result.filledKeys).toEqual(['contact.first_name']);
    expect(result.counts.yours).toBe(1);
  });

  it('T-754 AC 4: a field that changed between the plan and the first write gets nothing', () => {
    const planned = step([phone]);
    const changed = step([{ ...phone, label: 'Emergency contact phone' }]);
    const plan = ok(planAt(planned, phoneSpec, AT, noSaved));
    for (const now of [
      changed,
      step([{ ...phone, type: 'tel' }]),
      step([{ ...phone, name: 'other' }]),
      step([{ ...phone, groupLabel: 'References' }]),
      step([]),
    ]) {
      const { d, calls } = driver([now]);
      expect(fillStep(d, phoneSpec, AT, plan, both).counts.filled).toBe(0);
      expect(calls).toEqual([]);
    }
  });

  it('T-754 AC 4: a choice group whose choices changed gets nothing', () => {
    const planned = step([radio('work_auth', 'Yes'), radio('work_auth', 'No')]);
    const swapped = step([
      radio('work_auth', 'No', { selector: '#work_auth-Yes' }),
      radio('work_auth', 'Yes', { selector: '#work_auth-No' }),
    ]);
    const plan = ok(planAt(planned, spec, AT, noSaved));
    const { d, calls } = driver([swapped]);
    expect(fillStep(d, spec, AT, plan, values).counts.filled).toBe(0);
    expect(calls).toEqual([]);
  });

  it('T-754 AC 3: a consent named only by its choice is never planned', () => {
    const saved: SavedQuestions = {
      keys: new Set(['q:Almost done']),
      keyOf: (f) => `q:${f.label}`,
    };
    const snap = step([
      radio('done', 'I agree to the terms', { groupLabel: 'Almost done' }),
      radio('done', 'No', { groupLabel: 'Almost done' }),
    ]);
    const plan = ok(planAt(snap, spec, AT, saved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['never']);
  });

  it.each([
    'Do you have a disability?',
    'Date of birth',
    'What is your gender?',
    'Are you a protected veteran?',
    'Have you ever been convicted of a felony?',
    'What is your race or ethnicity?',
  ])('T-754 AC 3: a saved answer never fills the sensitive question "%s"', (label) => {
    const saved: SavedQuestions = { keys: new Set([`q:${label}`]), keyOf: (f) => `q:${f.label}` };
    const plan = ok(planAt(step([control({ name: 'q1', label })]), spec, AT, saved));
    expect(plan.asks).toEqual([]);
    expect(plan.yours.map((y) => y.why)).toEqual(['sensitive']);
  });

  it('T-754 AC 3: a table entry without the sensitive mark does not open a sensitive question', () => {
    const loose: StepSpec = { ...spec, keyFor: () => ({ key: 'contact.first_name' }) };
    const plan = ok(
      planAt(step([control({ name: 'x', label: 'Veteran status' })]), loose, AT, noSaved),
    );
    expect(plan.yours.map((y) => y.why)).toEqual(['sensitive']);
  });

  it('T-754 AC 3: a field that turns sensitive or never-fill before its write gets nothing', () => {
    const saved: SavedQuestions = {
      keys: new Set(['q:What is your notice period?']),
      keyOf: () => 'q:What is your notice period?',
    };
    const q = control({ name: 'q1', label: 'What is your notice period?' });
    const plan = ok(planAt(step([q]), spec, AT, saved));
    expect(plan.asks).toHaveLength(1);
    const answers = new Map<string, StepValue>([
      ['q:What is your notice period?', { kind: 'text', text: 'One month' }],
    ]);
    const { d, calls } = driver([step([{ ...q, label: 'What is your date of birth?' }])]);
    expect(fillStep(d, spec, AT, plan, answers).counts.filled).toBe(0);
    expect(calls).toEqual([]);
  });

  it('T-754 AC 3: on the saved-answer way a lone checkbox and a non-English question are the person\u2019s', () => {
    const labels = [
      'Can you start within a month?',
      'Sind Sie mit der Speicherung einverstanden?',
      'Pouvez-vous commencer dans un mois ?',
      '\u00bfPuede empezar en un mes?',
      'Gehaltsvorstellung',
    ];
    const saved: SavedQuestions = {
      keys: new Set(labels.map((l) => `q:${l}`)),
      keyOf: (f) => `q:${f.label}`,
    };
    const snap = step([
      ...labels.map((label, i) => control({ name: `q${String(i)}`, label })),
      control({ name: 'box', type: 'checkbox', label: 'Can you start within a month?' }),
    ]);
    const plan = ok(planAt(snap, spec, AT, saved));
    expect(plan.asks.map((a) => a.key)).toEqual(['q:Can you start within a month?']);
    expect(plan.yours).toHaveLength(5);
  });

  it('T-754 AC 5: the address and account fields are checked before the page is read', () => {
    const read: string[] = [];
    const d: StepDriver = {
      ...driver([step([first])]).d,
      hasAccountField: () => {
        read.push('account?');
        return true;
      },
      snapshot: () => {
        read.push('snapshot');
        return step([first]);
      },
    };
    expect(planStep(d, spec, { href: 'https://evil.example/x', pinned: PINNED }, noSaved)).toEqual({
      ok: false,
      reason: 'wrong_place',
    });
    expect(read).toEqual([]);
    expect(planStep(d, spec, AT, noSaved)).toEqual({ ok: false, reason: 'account' });
    expect(read).toEqual(['account?']);
  });

  it('T-754 AC 5: the fill checks the address and account fields again before it reads or writes', () => {
    const plan = ok(planAt(step([first]), spec, AT, noSaved));
    const moved = driver([step([first])]);
    const elsewhere = { href: 'https://jobs.smartrecruiters.com/OtherCo/1', pinned: PINNED };
    expect(fillStep(moved.d, spec, elsewhere, plan, both).status).toBe('wrong_place');
    const signIn: StepDriver = { ...driver([step([first])]).d, hasAccountField: () => true };
    expect(fillStep(signIn, spec, AT, plan, both).status).toBe('account');
    expect(moved.calls).toEqual([]);
  });

  it('T-754 AC 2: several choices are pressed one at a time, with the page read in between', () => {
    const box = (label: string) =>
      control({
        name: 'skills',
        type: 'checkbox',
        label,
        groupLabel: 'Which tools do you use?',
        selector: `#skills-${label}`,
      });
    const snap = step([box('SQL'), box('Python'), box('Excel')]);
    const skillSpec: StepSpec = {
      ...spec,
      keyFor: (f) => (f.name === 'skills' ? { key: 'skills.tools' } : null),
    };
    const chosen = new Map<string, StepValue>([
      ['skills.tools', { kind: 'choices', chosen: ['SQL', 'Python', 'Excel'] }],
    ]);
    const plan = ok(planAt(snap, skillSpec, AT, noSaved));

    const still = driver([snap]);
    expect(fillStep(still.d, skillSpec, AT, plan, chosen).filledKeys).toEqual(['skills.tools']);
    expect(still.calls).toEqual([
      'choose:#skills-SQL',
      'choose:#skills-Python',
      'choose:#skills-Excel',
    ]);

    // The page moves on after the first press: the second choice is not pressed.
    const moves = driver([snap, step([box('SQL')], 'Step 2')]);
    const result = fillStep(moves.d, skillSpec, AT, plan, chosen);
    expect(moves.calls).toEqual(['choose:#skills-SQL']);
    expect(result.status).toBe('page_moved');
    // What was pressed is reported, so the count never says that nothing was filled.
    expect(result.filledKeys).toEqual(['skills.tools']);
    expect(result.counts.filled).toBe(1);

    // The group changes under the fill: the rest is left.
    const changes = driver([snap, step([box('SQL'), box('Python'), box('I agree to the terms')])]);
    fillStep(changes.d, skillSpec, AT, plan, chosen);
    expect(changes.calls).toEqual(['choose:#skills-SQL']);
  });

  it('T-754 AC 2: when any choice is refused, none is pressed', () => {
    const snap = step([radio('work_auth', 'Yes'), radio('work_auth', 'No')]);
    const plan = ok(planAt(snap, spec, AT, noSaved));
    const { d, calls } = driver([snap], 'inside_link_or_button');
    const result = fillStep(d, spec, AT, plan, values);
    expect(calls).toEqual([]);
    expect(result.counts).toMatchObject({ filled: 0, yours: 1 });
  });
});
