/** T-913: step-up on the phone. One parameterised pass over every step-up route open to mobile. */
import { routes } from '@autopilot/contracts';
import { run, type Outcome, type StepUpGrant } from '@autopilot/app-client';
import { ApiError, MOBILE_STEP_UP_HEADER } from '@autopilot/contracts';
import { ENROLL_PATH } from './copy';
import { createStepUp, type StepUpAction } from './controller';
import { CONFIG, signedIn, type Rig } from '../testing/setup';

/** Every contract that needs a recent check and that the phone may call. */
const MOBILE_STEP_UP_ROUTES = Object.values(routes).filter(
  (r) =>
    (r as { stepUp?: boolean }).stepUp === true &&
    'audiences' in r.auth &&
    (r.auth.audiences as string[]).includes('mobile'),
);

/** A call to the fake API's guarded path for this route: it answers step_up_required without a grant. */
function actionFor(r: Rig, id: string, label = `Do ${id}`): StepUpAction<{ ok: true }> {
  return {
    label,
    run: (grant?: StepUpGrant) =>
      run(
        r.session.transport,
        async (opts) => {
          const res = await (opts.fetch ?? fetch)(`${opts.baseUrl}/v1/guarded/${id}`, {
            method: 'POST',
          });
          if (!res.ok) throw await asApiError(res);
          return (await res.json()) as { ok: true };
        },
        grant,
      ),
  };
}

async function asApiError(res: Response): Promise<Error> {
  return new ApiError(res.status, (await res.json()) as never);
}

const make = (r: Rig) =>
  createStepUp({ ports: r.ports, config: CONFIG, transport: r.session.transport });
const stepUpCalls = (r: Rig) => r.api.sent.filter((s) => s.url.includes('/v1/guarded/'));

describe('T-913 step-up on the phone', () => {
  it('T-913 AC 1: the parameterised cases below cover every step-up route open to mobile', () => {
    expect(MOBILE_STEP_UP_ROUTES.length).toBeGreaterThan(0);
  });

  describe.each(MOBILE_STEP_UP_ROUTES.map((r) => [r.id]))('T-913 AC 1: %s', (id) => {
    it('T-913 AC 2: asks, runs the browser step-up, and resumes the same action once with the grant', async () => {
      const r = await signedIn();
      const stepUp = make(r);
      const pending = stepUp.perform(actionFor(r, id, `Label for ${id}`), 'screen-a');
      await flush();
      expect(stepUp.view()).toEqual({ status: 'asking', label: `Label for ${id}`, failed: false });
      await stepUp.confirm();
      const outcome = await pending;
      expect(outcome).toEqual({ ok: true, value: { ok: true } });
      expect(stepUp.view()).toEqual({ status: 'idle' });
      const calls = stepUpCalls(r);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.headers[MOBILE_STEP_UP_HEADER]).toBeUndefined();
      expect(calls[1]?.headers[MOBILE_STEP_UP_HEADER]).toBe(r.api.grants[0]);
      expect(calls[1]?.url).toBe(calls[0]?.url);
    });

    it('T-913 AC 3: cancelling leaves everything unchanged: no browser result is used, no second call', async () => {
      const r = await signedIn();
      const stepUp = make(r);
      const pending = stepUp.perform(actionFor(r, id), 'screen-a');
      await flush();
      stepUp.dismiss();
      expect(await pending).toEqual({ ok: false, reason: 'step_up_required' });
      expect(stepUp.view()).toEqual({ status: 'idle' });
      expect(stepUpCalls(r)).toHaveLength(1);
      expect(r.api.grants).toHaveLength(0);
    });

    it('T-913 AC 2: changing the screen cancels it', async () => {
      const r = await signedIn();
      const stepUp = make(r);
      const pending = stepUp.perform(actionFor(r, id), 'screen-a');
      await flush();
      stepUp.screenChanged('screen-a');
      expect(stepUp.view().status).toBe('asking');
      stepUp.screenChanged('screen-b');
      expect(await pending).toEqual({ ok: false, reason: 'step_up_required' });
      expect(stepUp.view()).toEqual({ status: 'idle' });
      expect(stepUpCalls(r)).toHaveLength(1);
    });
  });

  it('T-913 AC 2: a screen change while the browser is open drops the grant unused', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const pending = stepUp.perform(actionFor(r, 'x'), 'screen-a');
    await flush();
    const confirming = stepUp.confirm();
    stepUp.screenChanged('screen-b');
    await confirming;
    expect(await pending).toEqual({ ok: false, reason: 'step_up_required' });
    expect(stepUpCalls(r)).toHaveLength(1);
  });

  it('the browser opens only /m/step-up with the ticket and return link in the fragment', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const pending = stepUp.perform(actionFor(r, 'x'), 's');
    await flush();
    await stepUp.confirm();
    await pending;
    const opened = r.ports.browser.opened.at(-1);
    expect(opened?.url.startsWith(`${CONFIG.webOrigin}/m/step-up#t=`)).toBe(true);
    const fragment = new URLSearchParams(opened?.url.split('#')[1]);
    expect([...fragment.keys()].sort()).toEqual(['redirect_uri', 'state', 't']);
    expect(opened?.returnUrl).toBe(`${CONFIG.webOrigin}/m/callback`);
  });

  it('a cancelled or declined browser page ends the prompt or lets them retry, with no call resumed', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const pending = stepUp.perform(actionFor(r, 'x'), 's');
    await flush();
    r.api.pageAnswer('cancel');
    await stepUp.confirm();
    expect(await pending).toEqual({ ok: false, reason: 'step_up_required' });
    expect(stepUpCalls(r)).toHaveLength(1);

    const again = stepUp.perform(actionFor(r, 'x'), 's');
    await flush();
    r.api.pageAnswer('decline');
    await stepUp.confirm();
    expect(stepUp.view()).toEqual({ status: 'asking', label: 'Do x', failed: true });
    r.api.pageAnswer('approve');
    await stepUp.confirm();
    expect((await again).ok).toBe(true);
  });

  it('a return with the wrong state is refused', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const pending = stepUp.perform(actionFor(r, 'x'), 's');
    await flush();
    r.api.pageAnswer('wrong_state');
    await stepUp.confirm();
    expect(stepUp.view()).toEqual({ status: 'asking', label: 'Do x', failed: true });
    stepUp.dismiss();
    await pending;
    expect(r.api.grants).toHaveLength(0);
  });

  it('with no second factor it explains and links to enrolment, and resumes nothing', async () => {
    const r = await signedIn();
    r.api.guardedAnswersEnroll(true);
    const stepUp = make(r);
    const outcome = await stepUp.perform(actionFor(r, 'x', 'Delete it'), 's');
    expect(outcome).toEqual({ ok: false, reason: 'enroll_factor' });
    expect(stepUp.view()).toEqual({ status: 'enroll', label: 'Delete it' });
    expect(stepUp.enrollUrl()).toBe(`${CONFIG.webOrigin}${ENROLL_PATH}`);
    expect(r.ports.browser.opened).toHaveLength(1);
    stepUp.dismiss();
    expect(stepUp.view()).toEqual({ status: 'idle' });
  });

  it('other failures pass through untouched and open no prompt', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const outcome: Outcome<number> = await stepUp.perform(
      { label: 'x', run: () => Promise.resolve({ ok: false, reason: 'not_found' }) },
      's',
    );
    expect(outcome).toEqual({ ok: false, reason: 'not_found' });
    expect(stepUp.view()).toEqual({ status: 'idle' });
  });

  it('a second sensitive call while the prompt is open is refused, not stacked', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const first = stepUp.perform(actionFor(r, 'a', 'First'), 's');
    await flush();
    expect(await stepUp.perform(actionFor(r, 'b', 'Second'), 's')).toEqual({
      ok: false,
      reason: 'step_up_required',
    });
    expect(stepUp.view()).toMatchObject({ label: 'First' });
    stepUp.dismiss();
    await first;
  });

  it('the grant is held only inside the transport and never logged', async () => {
    const r = await signedIn();
    const stepUp = make(r);
    const pending = stepUp.perform(actionFor(r, 'x'), 's');
    await flush();
    await stepUp.confirm();
    await pending;
    const grant = r.api.grants[0] ?? 'none';
    expect(JSON.stringify(r.ports.logged)).not.toContain(grant);
    expect(JSON.stringify(stepUp.view())).not.toContain(grant);
  });
});

/** Lets the parked action reach the prompt. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
