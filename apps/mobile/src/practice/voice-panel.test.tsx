/** T-928 part 3b: the voice panel renders the controller's state, and the typed answer stays beside it. */
import { act, fireEvent, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import type { State } from '@autopilot/app-client/practice';
import { show } from '../ui/test-support';
import type { VoiceController } from './voice-controller';
import { VoicePanel, mmss } from './voice-panel';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));
jest.mock('expo-audio', () => ({ AudioModule: {}, IOSOutputFormat: {}, AudioQuality: {} }));

function fake(start: State) {
  let state = start;
  const listeners = new Set<(s: State) => void>();
  const calls: string[] = [];
  const controller: VoiceController = {
    state: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    record: () => {
      calls.push('record');
      return Promise.resolve();
    },
    stop: () => calls.push('stop'),
    send: () => calls.push('send'),
    discard: () => calls.push('discard'),
    consentWithdrawn: () => calls.push('consent_withdrawn'),
    permissionRevoked: () => calls.push('permission_revoked'),
    unmount: () => Promise.resolve(),
    signOut: () => calls.push('sign_out'),
  };
  const set = async (s: State) => {
    state = s;
    await act(() => {
      for (const l of listeners) l(s);
    });
  };
  return { controller, calls, set };
}
const idle: State = { phase: 'idle', notice: null, voice: true };
const recording = (elapsedMs: number): State => ({
  phase: 'recording',
  startedAtMs: 0,
  elapsedMs,
  warned: false,
  heardSound: true,
  routeChanged: false,
  notice: null,
});

describe('voice panel (T-928 part 3b)', () => {
  it('formats the time', () => {
    expect(mmss(42_000)).toBe('0:42');
    expect(mmss(180_000)).toBe('3:00');
  });

  it('shows nothing when the server does not allow voice', async () => {
    const f = fake(idle);
    await show(<VoicePanel controller={f.controller} canVoice={false} onSent={() => undefined} />);
    expect(screen.queryByTestId('voice-panel')).toBeNull();
  });

  it('T-928 AC 1: pressing Answer out loud asks the controller, and a recording always shows its bar with the time', async () => {
    const f = fake(idle);
    await show(<VoicePanel controller={f.controller} canVoice onSent={() => undefined} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Answer out loud' }));
    expect(f.calls).toEqual(['record']);
    await f.set(recording(42_000));
    expect(await screen.findByTestId('voice-recording-bar')).toBeTruthy();
    expect(screen.getByText('Recording 0:42')).toBeTruthy();
    expect(screen.getByText('2:18 left')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Stop' }));
    expect(f.calls).toContain('stop');
  });

  it('T-928 AC 2: a stop for a call ends in a usable answer the person can send or redo', async () => {
    const f = fake(idle);
    await show(<VoicePanel controller={f.controller} canVoice onSent={() => undefined} />);
    await f.set({
      phase: 'review',
      durationMs: 42_000,
      notice: { key: 'stopped_call', seconds: 42 },
    });
    expect(await screen.findByText(/Recording stopped for a call/u)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Send this answer' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Record again' }));
    expect(f.calls).toEqual(['send', 'discard', 'record']);
  });

  it('T-928 AC 2: a failed upload offers Retry and Discard with the message', async () => {
    const f = fake(idle);
    await show(<VoicePanel controller={f.controller} canVoice onSent={() => undefined} />);
    await f.set({ phase: 'upload_failed', durationMs: 42_000, notice: { key: 'upload_retry' } });
    await fireEvent.press(await screen.findByRole('button', { name: 'Retry' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Discard this recording' }));
    expect(f.calls).toEqual(['send', 'discard']);
    expect(screen.getAllByTestId('voice-notice')).toHaveLength(1);
  });
});

describe('voice panel states (T-928 part 3b)', () => {
  it('T-928 AC 4: with the microphone off the panel says so and links to settings', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    const f = fake({ phase: 'idle', notice: { key: 'mic_off' }, voice: false });
    await show(<VoicePanel controller={f.controller} canVoice onSent={() => undefined} />);
    expect(await screen.findByText(/Microphone access is off/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Answer out loud' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open settings' }));
    expect(open).toHaveBeenCalled();
  });

  it('says it is waiting, and tells the screen once the answer was sent', async () => {
    const sent = jest.fn();
    const f = fake({ phase: 'uploading', durationMs: 5_000, attempt: 0 });
    await show(<VoicePanel controller={f.controller} canVoice onSent={sent} />);
    expect(await screen.findByText('Sending your answer…')).toBeTruthy();
    await f.set({ phase: 'sent' });
    expect(sent).toHaveBeenCalled();
  });
});
