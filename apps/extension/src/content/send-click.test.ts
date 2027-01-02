/** T-957 part 2: when the page's side presses Submit, and what it says about the page. */
import type { DomSnapshot } from '@autopilot/ats-core';
import { greenhouseSpec } from '@autopilot/ats-adapters';
import { describe, expect, it } from 'vitest';
import type { RuntimeLike } from './run.js';
import { mayPress, pageFacts, pageState, startSend, type SendSpec } from './send-click.js';

const URL_HERE = 'http://127.0.0.1:4010/greenhouse/fixtureco/jobs/1';
type Control = DomSnapshot['controls'][number];
const control = (over: Partial<Control> = {}): Control => ({
  selector: '#email',
  tag: 'input',
  type: 'email',
  name: 'email',
  id: 'email',
  label: 'Email',
  groupLabel: '',
  optionValue: '',
  options: [],
  required: true,
  maxLength: null,
  autocomplete: '',
  accept: '',
  visible: true,
  invalid: false,
  empty: false,
  formId: 'application-form',
  ...over,
});
const SUBMIT = {
  selector: '#submit_app',
  text: 'Submit application',
  type: 'submit',
  visible: true,
  markers: ['data-qa=btn-submit'],
};
const page = (over: Partial<DomSnapshot> = {}): DomSnapshot => ({
  url: URL_HERE,
  title: 'Apply',
  controls: [control()],
  buttons: [SUBMIT],
  frames: [],
  challengeMarkers: [],
  headings: [],
  alerts: [],
  account: [],
  ...over,
});
const PASSIVE = { challengeMarkers: ['grecaptcha-badge'] };
const PUZZLE = {
  frames: [{ src: 'https://www.google.com/recaptcha/api2/anchor', title: '', visible: true }],
};
const THANKS = page({ headings: ['Thank you for applying.'], buttons: [], controls: [] });
const spec: SendSpec = greenhouseSpec;

describe('which pages a build presses on (T-957 D8)', () => {
  it.each(['dev', 'test', 'staging', '', 'PROD', 'production'])(
    'T-957 AC 2: a %j build never presses on a real host',
    (target) => {
      expect(mayPress('https://boards.greenhouse.io/acme/jobs/1', target)).toBe(false);
      expect(mayPress('https://jobs.lever.co/acme/1/apply', target)).toBe(false);
      expect(mayPress('https://jobs.ashbyhq.com/acme/1', target)).toBe(false);
    },
  );

  it('outside production only the loopback fixtures; in production only the adapter hosts', () => {
    for (const t of ['dev', 'test', 'staging']) expect(mayPress(URL_HERE, t)).toBe(true);
    expect(mayPress(URL_HERE, 'prod')).toBe(false);
    expect(mayPress('https://boards.greenhouse.io/acme/jobs/1', 'prod')).toBe(true);
    for (const url of [
      'https://careers.acme.example/jobs/1',
      'https://www.linkedin.com/jobs/1',
      'http://boards.greenhouse.io/acme/jobs/1',
      'not a url',
    ])
      expect(mayPress(url, 'prod'), url).toBe(false);
  });
});

describe('what the page says (T-957)', () => {
  it('names what is wrong by kind only', () => {
    expect(pageFacts(spec, page())).toEqual({
      url: URL_HERE,
      checkClass: 'none',
      signedIn: false,
      issueKinds: [],
    });
    const wrong = page({
      controls: [control({ empty: true }), control({ selector: '#n', name: 'n', invalid: true })],
      alerts: ['ada@example.com was rejected'],
      buttons: [],
    });
    const facts = pageFacts(spec, wrong);
    expect([...facts.issueKinds].sort()).toEqual([
      'invalid_field',
      'no_submit_button',
      'page_error',
      'required_empty',
    ]);
    expect(JSON.stringify(facts)).not.toContain('ada@');
  });

  it('gives a check its class, not an issue', () => {
    expect(pageFacts(spec, page(PASSIVE))).toMatchObject({ checkClass: 'passive', issueKinds: [] });
    expect(pageFacts(spec, page(PUZZLE)).checkClass).toBe('interactive');
  });

  it('T-957 AC 7: says when the page is signed in to MyGreenhouse', () => {
    expect(pageFacts(spec, page({ account: ['my_greenhouse'] })).signedIn).toBe(true);
    expect(pageFacts(spec, page({ account: ['sign_out'] })).signedIn).toBe(true);
    const noAccounts = { ...greenhouseSpec, signedIn: undefined } as unknown as SendSpec;
    expect(pageFacts(noAccounts, page({ account: ['sign_out'] })).signedIn).toBe(false);
  });

  it('after a press: a confirmation, a puzzle, new errors, or nothing', () => {
    expect(pageState(spec, THANKS)).toBe('confirmed');
    expect(pageState(spec, page(PUZZLE))).toBe('check');
    expect(pageState(spec, page({ controls: [control({ invalid: true })] }))).toBe('errors');
    expect(pageState(spec, page({ alerts: ['Fix this'] }))).toBe('errors');
    // It stood there before the press, so the press did not cause it.
    expect(pageState(spec, page({ alerts: ['Cookies'] }), ['Cookies'])).toBe('none');
    expect(pageState(spec, page(PASSIVE))).toBe('none');
  });
});

/** The page's side with a fake document: one button that counts its presses. */
function rig(opts: { target?: string; disabled?: boolean; framed?: boolean } = {}) {
  const shown = { now: page() };
  let presses = 0;
  let after = THANKS;
  const button = {
    disabled: opts.disabled ?? false,
    click: () => {
      presses += 1;
      shown.now = after;
    },
  };
  const view: { parent?: unknown } = {};
  view.parent = opts.framed === true ? {} : view;
  type Cb = Parameters<RuntimeLike['onMessage']['addListener']>[0];
  let listener: Cb = () => undefined;
  startSend(spec, {
    document: { querySelector: () => button, defaultView: view } as unknown as Document,
    runtime: { id: 'ext', onMessage: { addListener: (cb) => (listener = cb) } },
    snapshot: () => shown.now,
    buildTarget: opts.target ?? 'test',
    wait: () => Promise.resolve(),
    toLastStep: () => Promise.resolve(),
  });
  return {
    shown,
    presses: () => presses,
    goesTo: (p: DomSnapshot) => (after = p),
    say: (msg: unknown, from = 'ext') =>
      new Promise<unknown>((resolve) => {
        if (listener(msg, { id: from }, resolve) !== true) resolve('ignored');
      }),
  };
}
/** As the background does: the page says what it shows, and then the server's yes arrives. */
async function asked(opts: Parameters<typeof rig>[0] = {}, before: Partial<DomSnapshot> = {}) {
  const r = rig(opts);
  r.shown.now = page(before);
  await r.say({ type: 'send.page' });
  return r;
}
const go = { type: 'send.click', url: URL_HERE, checkClass: 'none' };

describe('the press (T-957 D5)', () => {
  it('presses once and reports what follows', async () => {
    const r = await asked();
    expect(await r.say(go)).toEqual({ clicked: true, state: 'confirmed' });
    expect(r.presses()).toBe(1);
    // A second go in the same page finds the button used up.
    r.shown.now = page();
    expect(await r.say(go)).toEqual({ clicked: false });
    expect(r.presses()).toBe(1);
  });

  it('gives up watching after 30 seconds', async () => {
    const r = await asked();
    r.goesTo(page());
    expect(await r.say(go)).toEqual({ clicked: true, state: 'none' });
  });

  it.each<[string, Partial<DomSnapshot>]>([
    ['another address', { url: `${URL_HERE}?x=1` }],
    ['a puzzle', PUZZLE],
    ['a passive check the server was not told of', PASSIVE],
    ['a field that emptied', { controls: [control({ empty: true })] }],
    ['no button', { buttons: [] }],
    ['a signed-in account', { account: ['sign_out'] }],
    ['an alert the server was not told of', { alerts: ['Your session ran out.'] }],
  ])('does not press when the page changed: %s', async (_name, change) => {
    const r = await asked();
    r.shown.now = page(change);
    expect(await r.say(go)).toEqual({ clicked: false });
    expect(r.presses()).toBe(0);
  });

  it('presses past an alert that the server was told of, and not past a second one', async () => {
    const old = { alerts: ['We use cookies.'] };
    expect(await (await asked({}, old)).say(go)).toMatchObject({ clicked: true });
    const r = await asked({}, old);
    r.shown.now = page({ alerts: [...old.alerts, 'This job is closed.'] });
    expect(await r.say(go)).toEqual({ clicked: false });
    expect(r.presses()).toBe(0);
  });

  it('does not press a page that never said what it shows, such as one that loaded again', async () => {
    const r = rig();
    expect(await r.say(go)).toEqual({ clicked: false });
    expect(r.presses()).toBe(0);
  });

  it('does not press a disabled button, and leaves a passive check the server knows of alone', async () => {
    expect(await (await asked({ disabled: true })).say(go)).toEqual({ clicked: false });
    const r = await asked();
    r.shown.now = page(PASSIVE);
    expect(await r.say({ ...go, checkClass: 'passive' })).toMatchObject({ clicked: true });
  });

  it('T-957 AC 2: a forged go on a real host does nothing in a staging build', async () => {
    const real = 'https://boards.greenhouse.io/acme/jobs/1';
    const r = await asked({ target: 'staging' }, { url: real });
    expect(await r.say({ ...go, url: real })).toEqual({ clicked: false });
    expect(r.presses()).toBe(0);
  });

  it('listens to its own extension only, in the top frame only, and to nothing it does not know', async () => {
    const r = rig();
    expect(await r.say(go, 'someone-else')).toBe('ignored');
    expect(await r.say({ ...go, extra: 1 })).toBe('ignored');
    expect(await r.say({ ...go, checkClass: 'interactive' })).toBe('ignored');
    expect(await rig({ framed: true }).say(go)).toBe('ignored');
    expect(r.presses()).toBe(0);
    expect(await r.say({ type: 'send.state' })).toEqual({ state: 'none' });
  });
});
