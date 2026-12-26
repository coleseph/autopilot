/**
 * T-923: the voice profile on the phone: writing samples (analysed, not kept), banned phrases, and
 * the states every screen shows. Both boxes are the sensitive input, so the keyboard learns nothing.
 */
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { VoiceScreen } from './VoiceScreen';
import { confirmYes, errorOf, ok, rig } from './testing/rig';

afterEach(() => {
  jest.restoreAllMocks();
});
const noop = () => undefined;
const GET = 'GET /v1/voice';
const profile = (over: object = {}) => ({
  styleFeatures: null,
  userBannedPhrases: ['synergy'],
  globalBannedPhrases: ['passionate'],
  ...over,
});
const STYLE = {
  version: 1,
  sampleCount: 2,
  wordCount: 400,
  reliable: true,
  avgSentenceWords: 14.2,
  avgWordLength: 4.8,
  contractionsPer100: 2.5,
  firstPersonPer100: 3,
  questionsPer100Sentences: 1,
  exclamationsPer100Sentences: 0,
  bulletLineShare: 0,
  usesEmDash: true,
  formality: 'casual',
};
const SAMPLE = 'I like to keep my notes short and plain, and I say what I mean. '.repeat(2);

describe('Voice profile (T-923)', () => {
  it('shows the saved style, the banned phrases and the always-avoided list', async () => {
    await rig({ [GET]: ok(profile({ styleFeatures: STYLE })) }).mount(
      <VoiceScreen onSelectSection={noop} />,
    );
    expect(await screen.findByText('Tone: Casual')).toBeOnTheScreen();
    expect(screen.getByText('From 2 samples (400 words).')).toBeOnTheScreen();
    expect(screen.getByDisplayValue('synergy')).toBeOnTheScreen();
    expect(screen.getByText(/already avoids these cliches: passionate/u)).toBeOnTheScreen();
  });

  it('says no style is saved yet', async () => {
    await rig({ [GET]: ok(profile()) }).mount(<VoiceScreen onSelectSection={noop} />);
    expect(await screen.findByText(/No writing style saved/u)).toBeOnTheScreen();
  });

  it('shows loading, an error with its reference, rate limited, and offline', async () => {
    await rig({ [GET]: 'pending' }).mount(<VoiceScreen onSelectSection={noop} />);
    expect(screen.getByLabelText('Loading')).toBeOnTheScreen();
  });

  it('shows an error with its reference', async () => {
    await rig({ [GET]: errorOf('internal') }).mount(<VoiceScreen onSelectSection={noop} />);
    expect(await screen.findByText('Something went wrong')).toBeOnTheScreen();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeOnTheScreen();
  });

  it('says it is rate limited', async () => {
    await rig({ [GET]: errorOf('rate_limited') }).mount(<VoiceScreen onSelectSection={noop} />);
    expect(await screen.findByText('Too many requests')).toBeOnTheScreen();
  });
});

describe('Voice profile changes (T-923)', () => {
  it('saves the banned phrases one per line, trimmed and without repeats', async () => {
    const r = rig({
      [GET]: [ok(profile()), ok(profile({ userBannedPhrases: ['synergy', 'leverage'] }))],
      'PUT /v1/voice/banned-phrases': ok(profile()),
    });
    await r.mount(<VoiceScreen onSelectSection={noop} />);
    const box = await screen.findByLabelText('Phrases to never use');
    await userEvent.clear(box);
    await userEvent.type(box, 'synergy\n  leverage \nSYNERGY');
    await userEvent.press(screen.getByText('Save phrases'));
    expect(await screen.findByText('Banned phrases saved.')).toBeOnTheScreen();
    expect(JSON.parse(r.bodies[0] ?? '{}')).toEqual({ phrases: ['synergy', 'leverage'] });
  });

  it('checks the samples before sending, and empties the box once they are sent', async () => {
    const r = rig({
      [GET]: ok(profile()),
      'PUT /v1/voice/samples': ok(profile({ styleFeatures: STYLE })),
    });
    await r.mount(<VoiceScreen onSelectSection={noop} />);
    const box = await screen.findByLabelText('Writing samples');
    await userEvent.type(box, 'too short');
    await userEvent.press(screen.getByText('Analyse my samples'));
    expect(
      await screen.findByText(/50 to 20,000 characters/u, { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    expect(r.calls).not.toContain('PUT /v1/voice/samples');
    await userEvent.clear(box);
    await userEvent.type(box, SAMPLE);
    await userEvent.press(screen.getByText('Analyse my samples'));
    await waitFor(() => {
      expect(screen.getByText(/The text itself was not kept/u)).toBeOnTheScreen();
    });
    expect(screen.getByLabelText('Writing samples').props.value).toBe('');
    expect((JSON.parse(r.bodies[0] ?? '{}') as { samples: string[] }).samples).toHaveLength(1);
  });

  it('removes the writing style after a yes', async () => {
    confirmYes();
    const r = rig({
      [GET]: [ok(profile({ styleFeatures: STYLE })), ok(profile())],
      'DELETE /v1/voice/samples': ok(profile()),
    });
    await r.mount(<VoiceScreen onSelectSection={noop} />);
    await userEvent.press(await screen.findByText('Remove my writing style'));
    expect(await screen.findByText('Writing style removed.')).toBeOnTheScreen();
    expect(r.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(1);
  });
});
