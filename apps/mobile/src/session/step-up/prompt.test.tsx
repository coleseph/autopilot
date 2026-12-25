/* eslint-disable max-lines-per-function -- one describe with a case per prompt state */
/** T-913: the shared prompt shows the action, confirms, and offers enrolment when there is no factor. */
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { createStepUp } from './controller';
import { STEP_UP_COPY } from './copy';
import { StepUpProvider } from './prompt';
import { CONFIG, signedIn } from '../testing/setup';
import { show } from '../../ui/test-support';

const fail = (reason: 'step_up_required' | 'enroll_factor') => ({ ok: false as const, reason });

describe('T-913 the step-up prompt', () => {
  it('names the action and resumes that action on confirm', async () => {
    const r = await signedIn();
    const stepUp = createStepUp({ ports: r.ports, config: CONFIG, transport: r.session.transport });
    await show(
      <StepUpProvider stepUp={stepUp} screen="a" openLink={() => {}}>
        {null}
      </StepUpProvider>,
    );
    const runs: (boolean | undefined)[] = [];
    let result: unknown;
    await act(async () => {
      await Promise.resolve();
      void stepUp
        .perform(
          {
            label: 'Delete your account',
            run: (grant) => {
              runs.push(grant === undefined);
              return Promise.resolve(
                grant === undefined ? fail('step_up_required') : { ok: true as const, value: 1 },
              );
            },
          },
          'a',
        )
        .then((o) => {
          result = o;
        });
    });
    expect(screen.getByText('Delete your account')).toBeTruthy();
    expect(screen.getByText(STEP_UP_COPY.title)).toBeTruthy();
    await act(async () => {
      await userEvent.press(screen.getByText(STEP_UP_COPY.confirm));
    });
    await waitFor(() => {
      expect(result).toEqual({ ok: true, value: 1 });
    });
    expect(runs).toEqual([true, false]);
    expect(screen.queryByText(STEP_UP_COPY.title)).toBeNull();
  });

  it('with no second factor it links to enrolment on the web', async () => {
    const r = await signedIn();
    const opened: string[] = [];
    const stepUp = createStepUp({ ports: r.ports, config: CONFIG, transport: r.session.transport });
    await show(
      <StepUpProvider stepUp={stepUp} screen="a" openLink={(u) => opened.push(u)}>
        {null}
      </StepUpProvider>,
    );
    await act(async () => {
      await stepUp.perform(
        { label: 'Export', run: () => Promise.resolve(fail('enroll_factor')) },
        'a',
      );
    });
    expect(screen.getByText(STEP_UP_COPY.enrollBody)).toBeTruthy();
    await act(async () => {
      await userEvent.press(screen.getByText(STEP_UP_COPY.enrollLink));
    });
    expect(opened).toEqual([`${CONFIG.webOrigin}/settings/security`]);
  });

  it('closing the prompt cancels it', async () => {
    const r = await signedIn();
    const stepUp = createStepUp({ ports: r.ports, config: CONFIG, transport: r.session.transport });
    await show(
      <StepUpProvider stepUp={stepUp} screen="a" openLink={() => {}}>
        {null}
      </StepUpProvider>,
    );
    let result: unknown;
    await act(async () => {
      await Promise.resolve();
      void stepUp
        .perform({ label: 'X', run: () => Promise.resolve(fail('step_up_required')) }, 'a')
        .then((o) => {
          result = o;
        });
    });
    await act(async () => {
      await userEvent.press(screen.getByText(STEP_UP_COPY.cancel));
    });
    expect(result).toEqual(fail('step_up_required'));
    expect(stepUp.view()).toEqual({ status: 'idle' });
  });
});
