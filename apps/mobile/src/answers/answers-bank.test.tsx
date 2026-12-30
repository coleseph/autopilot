/**
 * T-923: the answers bank on the phone. Every state the screen definition of done lists is shown
 * here (loading, empty, error, offline, rate limited), and the write path runs once per tap.
 */
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { MASK } from '../security/sensitive-value';
import { AnswersScreen } from './AnswersScreen';
import { errorOf, ok, rig } from './testing/rig';

jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: () => undefined,
  useScreenshotListener: () => undefined,
  enableAppSwitcherProtectionAsync: () => Promise.resolve(),
}));
jest.mock('../security/clipboard', () => ({
  sensitiveClipboard: () => ({ copy: () => Promise.resolve(true) }),
}));

afterEach(() => {
  jest.restoreAllMocks();
});
const noop = () => undefined;
const GET = 'GET /v1/answers';
const page = (items: unknown[]) => ({ items, nextCursor: null });
const answer = (over: object = {}) => ({
  intentKey: 'phone',
  label: 'Phone number',
  answerType: 'tel',
  value: '555-0100',
  source: 'user',
  confirmedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const ADA = answer({ intentKey: 'first_name', label: 'First name', value: 'Ada' });

describe('Answers bank states (T-923)', () => {
  it('shows a saved answer masked, where it came from, and what is still unanswered', async () => {
    await rig({ [GET]: ok(page([answer()])) }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(await screen.findByText('Phone number')).toBeOnTheScreen();
    expect(screen.getByText('You wrote this. Confirmed 2026-12-01.')).toBeOnTheScreen();
    expect(screen.getByText(MASK)).toBeOnTheScreen();
    expect(screen.queryByText('555-0100')).toBeNull();
    expect(screen.getByText('First name')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Answer: Phone number')).toBeNull();
  });

  it('shows the loading state while the bank is read', async () => {
    await rig({ [GET]: 'pending' }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
  });

  it('shows the empty state with the standard questions to answer', async () => {
    await rig({ [GET]: ok(page([])) }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(await screen.findByText('No saved answers yet')).toBeOnTheScreen();
    expect(screen.getByText('Questions most forms ask')).toBeOnTheScreen();
  });

  it('shows an error with its reference, rate limited, and offline', async () => {
    await rig({ [GET]: errorOf('internal') }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(await screen.findByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeOnTheScreen();
  });

  it('says it is rate limited', async () => {
    await rig({ [GET]: errorOf('rate_limited') }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(await screen.findByText('Too many requests')).toBeOnTheScreen();
  });

  it('says it is offline when nothing answers', async () => {
    await rig({ [GET]: 'no_response' }).mount(<AnswersScreen onSelectSection={noop} />);
    expect(await screen.findByText(/offline/iu)).toBeOnTheScreen();
  });
});

describe('Answers bank changes (T-923)', () => {
  it('saves a new answer once per tap, then reads the bank again', async () => {
    const r = rig({
      [GET]: [ok(page([])), ok(page([ADA]))],
      'PUT /v1/answers/first_name': ok(ADA),
    });
    await r.mount(<AnswersScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByLabelText('Answer: First name'));
    await userEvent.type(screen.getByLabelText('Your answer'), 'Ada');
    await userEvent.press(screen.getByText('Save answer'));
    await waitFor(() => {
      expect(screen.getByText('Answer saved.')).toBeOnTheScreen();
    });
    expect(r.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
    expect(JSON.parse(r.bodies[0] ?? '{}')).toEqual({ value: 'Ada' });
    expect(r.calls.filter((c) => c === GET)).toHaveLength(2);
  });

  it('changes an answer from an empty box, so a saved value is never put in a field', async () => {
    await rig({ [GET]: ok(page([answer()])) }).mount(<AnswersScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByLabelText('Change answer for Phone number'));
    expect(screen.getByLabelText('Your answer').props.value).toBe('');
    expect(screen.getByText(/replaces the one you saved/u)).toBeOnTheScreen();
  });

  it('offers yes and no for a yes-or-no question, with neither chosen', async () => {
    await rig({ [GET]: ok(page([])) }).mount(<AnswersScreen onSelectSection={noop} />);
    const ask = 'Are you legally authorized to work in the United States?';
    await userEvent.press(await screen.findByLabelText(`Answer: ${ask}`));
    for (const name of ['Yes', 'No'])
      expect(screen.getByRole('radio', { name })).not.toBeSelected();
  });

  it('keeps the box and says the outcome is unknown when the save gets no answer', async () => {
    await rig({ [GET]: ok(page([])), 'PUT /v1/answers/first_name': 'no_response' }).mount(
      <AnswersScreen onSelectSection={noop} />,
    );
    await userEvent.press(await screen.findByLabelText('Answer: First name'));
    await userEvent.type(screen.getByLabelText('Your answer'), 'Ada');
    await userEvent.press(screen.getByText('Save answer'));
    expect(await screen.findByText(/may have/iu)).toBeOnTheScreen();
    expect(screen.getByLabelText('Your answer')).toBeOnTheScreen();
  });

  it('moves to another section from the tabs', async () => {
    const picked: string[] = [];
    await rig({ [GET]: ok(page([])) }).mount(
      <AnswersScreen onSelectSection={(s) => void picked.push(s)} />,
    );
    await userEvent.press(await screen.findByRole('tab', { name: 'Self-ID' }));
    expect(picked).toEqual(['self-id']);
  });
});
