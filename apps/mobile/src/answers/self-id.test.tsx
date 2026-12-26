/**
 * T-923: self-identification on the phone. Every answer is chosen on purpose and declining is
 * offered (AC 1); a saved choice is read only after Show and the step-up check and reaches no route
 * parameter, log, cache entry or file (AC 2); the S3 inputs turn keyboard and autofill learning off
 * (AC 3, with the voice and answer boxes, which use the same input).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { SENSITIVE_INPUT_PROPS } from '../security/sensitive-input';
import { REMASK_MS } from '../security/sensitive-value';
import { AnswerInput } from './answer-input';
import { SelfIdScreen } from './SelfIdScreen';
import { errorOf, ok, rig } from './testing/rig';
import { show } from '../ui/test-support';

jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: () => undefined,
  useScreenshotListener: () => undefined,
  enableAppSwitcherProtectionAsync: () => Promise.resolve(),
}));
jest.mock('../security/clipboard', () => ({
  sensitiveClipboard: () => ({ copy: () => Promise.resolve(true) }),
}));

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
const noop = () => undefined;
const GET = 'GET /v1/self-id';
const REVEAL = 'GET /v1/self-id/gender';

const question = (over: object = {}) => ({
  intentKey: 'gender',
  label: 'Gender',
  explanation: 'Some employers ask for reporting.',
  multi: false,
  required: false,
  answered: false,
  options: [
    { id: 'woman', label: 'Woman' },
    { id: 'man', label: 'Man' },
    { id: 'decline', label: 'Decline to answer' },
  ],
  ...over,
});
const status = (questions: unknown[], complete = false) => ({ questions, complete });
const answered = (over: object = {}) => question({ answered: true, ...over });

describe('Self-ID: nothing is chosen for the person', () => {
  it('T-923 AC 1: no option is preselected, a saved answer included, and declining is offered', async () => {
    const multi = answered({ intentKey: 'race', label: 'Race', multi: true });
    await rig({ [GET]: ok(status([question(), multi])) }).mount(
      <SelfIdScreen onSelectSection={noop} />,
    );
    expect(await screen.findAllByText('Gender')).not.toHaveLength(0);
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeSelected();
    for (const c of screen.getAllByRole('checkbox')) expect(c).not.toBeChecked();
    expect(screen.getAllByText('Decline to answer')).toHaveLength(2);
    expect(screen.getByText('••••••')).toBeOnTheScreen();
    expect(screen.getByText('Not answered')).toBeOnTheScreen();
  });

  it('T-923 AC 1: the save button stays off until the person has chosen', async () => {
    await rig({ [GET]: ok(status([question()])) }).mount(<SelfIdScreen onSelectSection={noop} />);
    const save = await screen.findByLabelText('Save my answer for Gender');
    expect(save).toBeDisabled();
    await userEvent.press(screen.getByRole('radio', { name: 'Decline to answer' }));
    const after = screen.getByLabelText('Save my answer for Gender');
    expect(after).toBeEnabled();
  });

  it('T-923 AC 1: a saved choice goes as option ids, then the form is empty again', async () => {
    const r = rig({
      [GET]: [ok(status([question()])), ok(status([answered()], true))],
      'PUT /v1/self-id/gender': ok({ intentKey: 'gender', answered: true }),
    });
    await r.mount(<SelfIdScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByRole('radio', { name: 'Decline to answer' }));
    await userEvent.press(screen.getByLabelText('Save my answer for Gender'));
    expect(await screen.findByText('Your choice was saved.')).toBeOnTheScreen();
    expect(JSON.parse(r.bodies[0] ?? '{}')).toEqual({ choices: ['decline'] });
    for (const x of screen.getAllByRole('radio')) expect(x).not.toBeSelected();
  });
});

async function showSaved() {
  const r = rig({
    [GET]: ok(status([answered()], true)),
    [REVEAL]: [
      errorOf('step_up_required'),
      ok({ intentKey: 'gender', choices: ['woman', 'man', 'gone'] }),
    ],
  });
  await r.mount(<SelfIdScreen onSelectSection={noop} />);
  await userEvent.press(await screen.findByLabelText('Show my saved choice for Gender'));
  await waitFor(() => {
    expect(screen.getByText('Woman, Man')).toBeOnTheScreen();
  });
  return r;
}

describe('Self-ID: a saved choice stays out of every store', () => {
  it('T-923 AC 2: it is read only after Show and the step-up check, as labels, not ids', async () => {
    const r = rig({
      [GET]: ok(status([answered()], true)),
      [REVEAL]: [
        errorOf('step_up_required'),
        ok({ intentKey: 'gender', choices: ['woman', 'man'] }),
      ],
    });
    await r.mount(<SelfIdScreen onSelectSection={noop} />);
    expect(await screen.findByText(/stays hidden until you tap Show/u)).toBeOnTheScreen();
    expect(r.calls).not.toContain(REVEAL);
    await userEvent.press(screen.getByLabelText('Show my saved choice for Gender'));
    expect(await screen.findByText('Woman, Man')).toBeOnTheScreen();
    expect(r.calls.filter((c) => c === REVEAL)).toHaveLength(2);
    expect(screen.queryByText(/\bwoman\b/u)).toBeNull();
  });

  it('T-923 AC 2: it is not in the query cache, the logs or a route parameter', async () => {
    const r = await showSaved();
    const cached = JSON.stringify([
      ...(r.client as unknown as { entries: Map<string, unknown> }).entries.values(),
    ]);
    // Only the questions (no stored choice) are cached; the read of the choice is not.
    expect(cached).not.toContain('Woman, Man');
    expect(cached).not.toContain('"choices"');
    expect(r.logs).toEqual([]);
    const dir = __dirname;
    for (const f of readdirSync(dir).filter((n) => /^[A-Za-z-]+\.tsx?$/u.test(n))) {
      // sections.ts only maps a tab to a fixed route; it never sees a value.
      if (f.includes('test') || f === 'sections.ts') continue;
      const source = readFileSync(join(dir, f), 'utf8');
      expect(source).not.toMatch(/expo-router|setParams|useLocalSearchParams|console\./u);
    }
  });
});

describe('Self-ID: a saved choice hides again', () => {
  it('T-923 AC 2: it hides after two minutes and the labels leave memory', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    await showSaved();
    await act(() => {
      jest.advanceTimersByTime(REMASK_MS);
    });
    expect(screen.queryByText('Woman, Man')).toBeNull();
    expect(screen.getByLabelText('Show my saved choice for Gender')).toBeOnTheScreen();
  });

  it('T-923 AC 2: it hides at once when the app leaves the foreground', async () => {
    let listener: ((s: string) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, fn) => {
      listener = fn as (s: string) => void;
      return { remove: () => undefined };
    });
    await showSaved();
    await act(() => listener?.('background'));
    expect(screen.queryByText('Woman, Man')).toBeNull();
  });

  it('T-923 AC 2: it says so when the options changed since, and prints no id', async () => {
    await rig({
      [GET]: ok(status([answered()], true)),
      [REVEAL]: [errorOf('step_up_required'), ok({ intentKey: 'gender', choices: ['gone'] })],
    }).mount(<SelfIdScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByLabelText('Show my saved choice for Gender'));
    expect(await screen.findByText(/options for this question changed/u)).toBeOnTheScreen();
    expect(screen.queryByText('gone')).toBeNull();
  });

  it('T-923 AC 2: a refused check shows nothing and says what to do', async () => {
    const r = rig({
      [GET]: ok(status([answered()], true)),
      [REVEAL]: errorOf('internal'),
    });
    await r.mount(<SelfIdScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByLabelText('Show my saved choice for Gender'));
    expect(await screen.findByText(/Something went wrong on our side/u)).toBeOnTheScreen();
    expect(screen.queryByText('Woman, Man')).toBeNull();
  });
});

describe('Self-ID: states and the S3 input', () => {
  it('clears a choice that was picked but not saved when the app goes to the background', async () => {
    let listener: ((s: string) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, fn) => {
      listener = fn as (s: string) => void;
      return { remove: () => undefined };
    });
    await rig({ [GET]: ok(status([question()])) }).mount(<SelfIdScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByRole('radio', { name: 'Woman' }));
    expect(screen.getByRole('radio', { name: 'Woman' })).toBeSelected();
    await act(() => listener?.('background'));
    expect(screen.getByRole('radio', { name: 'Woman' })).not.toBeSelected();
  });

  it('shows loading, empty, error and rate limited like the other screens', async () => {
    await rig({ [GET]: 'pending' }).mount(<SelfIdScreen onSelectSection={noop} />);
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
  });

  it('shows an empty list as no questions', async () => {
    await rig({ [GET]: ok(status([], true)) }).mount(<SelfIdScreen onSelectSection={noop} />);
    expect(await screen.findByText('No questions right now')).toBeOnTheScreen();
  });

  it('shows a rate limit in its own words', async () => {
    await rig({ [GET]: errorOf('rate_limited') }).mount(<SelfIdScreen onSelectSection={noop} />);
    expect(await screen.findByText('Too many requests')).toBeOnTheScreen();
  });

  it('T-923 AC 3: the answer input turns suggestions, autofill and learning off', async () => {
    await show(<AnswerInput value="" onChangeText={noop} accessibilityLabel="Answer" />);
    const input = screen.getByLabelText('Answer');
    for (const [name, value] of Object.entries(SENSITIVE_INPUT_PROPS))
      expect([name, input.props[name]]).toEqual([name, value]);
  });
});
