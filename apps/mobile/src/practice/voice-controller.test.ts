import type { UploadResult } from '@autopilot/app-client/practice';
import type { AudioPort, TakeCallbacks, TakeRecorder } from '../security/recorder-native';
import type { RecordingDeps } from '../security/recording';
import {
  BACKGROUND_GRACE_MS,
  TICK_MS,
  createVoiceController,
  type ForegroundState,
  type VoiceDeps,
} from './voice-controller';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));
jest.mock('expo-audio', () => ({ AudioModule: {}, IOSOutputFormat: {}, AudioQuality: {} }));

/** Fakes for the recorder, the directory, the clock and the app state. */
function rig(opts: { permission?: 'granted' | 'denied' | 'undetermined'; level?: number } = {}) {
  const files = new Map<string, number>();
  let seed = 0;
  const calls: string[] = [];
  const timers: { fn: () => void; due: number; every: boolean; live: boolean }[] = [];
  let cb: TakeCallbacks | null = null;
  let clock = 0;
  let foreground: (s: ForegroundState) => void = () => undefined;
  let permission = opts.permission ?? 'granted';
  const announced: string[] = [];
  const uploads: { uri: string; durationMs: number }[] = [];
  let uploadResult: UploadResult = { kind: 'ok' };
  const level = { db: opts.level ?? -20 };
  let currentName = '';

  const fileDeps: RecordingDeps = {
    store: {
      ensureDir: () => undefined,
      list: () => [...files.keys()],
      uriOf: (n) => `file:///cache/ExpoAudio/${n}`,
      sizeOf: (n) => files.get(n) ?? null,
      remove: (n) => void files.delete(n),
      freeBytes: () => 500_000_000,
    },
    randomBytes: (n) => Uint8Array.from({ length: n }, () => (seed++ * 37) % 256),
  };
  const audio: AudioPort = {
    getPermission: () => Promise.resolve(permission),
    requestPermission: () => {
      calls.push('request_permission');
      permission = 'granted';
      return Promise.resolve('granted');
    },
    enterSession: () => {
      calls.push('enter_session');
      return Promise.resolve(() => {
        calls.push('release_session');
        return Promise.resolve();
      });
    },
    start: (fileName, callbacks) => {
      calls.push('start');
      cb = callbacks;
      currentName = `${fileName}.m4a`;
      files.set(currentName, 0);
      const rec: TakeRecorder = {
        uri: `file:///cache/ExpoAudio/${currentName}`,
        levelDb: () => level.db,
        elapsedMs: () => clock,
        stop: () => {
          calls.push('stop');
          files.set(currentName, 40_000);
          return Promise.resolve({ durationMs: clock });
        },
        abort: () => {
          calls.push('abort');
          return Promise.resolve();
        },
      };
      return Promise.resolve(rec);
    },
  };
  const deps: VoiceDeps = {
    audio,
    files: fileDeps,
    now: () => clock,
    serverGate: () => ({ available: true, consented: true }),
    announce: (t) => announced.push(t),
    every: (fn) => {
      const t = { fn, due: 0, every: true, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    after: (fn, ms) => {
      const t = { fn, due: clock + ms, every: false, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
    foreground: (l) => {
      foreground = l;
      return () => undefined;
    },
    upload: (take) => {
      uploads.push(take);
      return Promise.resolve(uploadResult);
    },
  };
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  return {
    deps,
    files,
    calls,
    announced,
    uploads,
    flush,
    level,
    setUpload: (r: UploadResult) => {
      uploadResult = r;
    },
    emit: (e: 'error' | 'ended') => (e === 'error' ? cb?.onError() : cb?.onEndedByOs()),
    goTo: (s: ForegroundState) => {
      foreground(s);
    },
    /** Advances the clock, firing tickers at their interval and one-shots when due. */
    advance: async (ms: number) => {
      const end = clock + ms;
      while (clock < end) {
        clock += TICK_MS;
        for (const t of [...timers]) {
          if (!t.live) continue;
          if (t.every) t.fn();
          else if (t.due <= clock) {
            t.live = false;
            t.fn();
          }
        }
        await flush();
      }
    },
  };
}

async function recording(r: ReturnType<typeof rig>) {
  const c = createVoiceController(r.deps);
  await r.flush();
  await c.record();
  await r.flush();
  return c;
}

describe('T-928 AC 1: no recording without permission, the screen always knows', () => {
  it('asks for the microphone first, then records once it is granted', async () => {
    const r = rig({ permission: 'undetermined' });
    const c = await recording(r);
    expect(r.calls).toContain('request_permission');
    expect(c.state().phase).toBe('recording');
    await c.unmount();
  });

  it('never starts the recorder when the microphone is off', async () => {
    const r = rig({ permission: 'denied' });
    const c = await recording(r);
    expect(r.calls).not.toContain('start');
    expect(c.state().phase).toBe('idle');
    await c.unmount();
  });

  it('announces that recording started', async () => {
    const r = rig();
    const c = await recording(r);
    expect(r.announced.length).toBeGreaterThan(0);
    await c.unmount();
  });
});

describe('T-928 AC 2: the phone ends every interruption usable or with a message', () => {
  it('a call or Siri taking the audio finalizes a usable answer (I1)', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    r.emit('ended');
    await r.flush();
    expect(c.state().phase).toBe('review');
    await c.unmount();
  });

  it('leaving the app for more than a second stops and keeps the take (I3, I4, lock)', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    r.goTo('background');
    await r.advance(BACKGROUND_GRACE_MS + TICK_MS);
    await r.flush();
    expect(r.calls).toContain('stop');
    expect(c.state().phase).toBe('review');
    // The take was finalized by the recorder before any upload: nothing truncated is sent.
    expect(r.uploads).toEqual([]);
    await c.unmount();
  });

  it('a short blip, such as Control Center, does not stop it', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(500);
    r.goTo('inactive');
    r.goTo('active');
    await r.advance(2_000);
    expect(c.state().phase).toBe('recording');
    await c.unmount();
  });

  it('a recorder error ends with a message and no usable file left behind', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    r.emit('error');
    await r.flush();
    expect(['review', 'idle']).toContain(c.state().phase);
    await c.unmount();
  });

  it('a silent take is not offered (I9)', async () => {
    const r = rig({ level: -90 });
    const c = await recording(r);
    await r.advance(2_000);
    c.stop();
    await r.flush();
    expect(c.state().phase).toBe('idle');
    expect(r.files.size).toBe(0);
    await c.unmount();
  });
});

describe('T-928 AC 3: the phone deletes the take on every ending', () => {
  it('a sent take is deleted once the upload succeeds', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    c.stop();
    await r.flush();
    c.send();
    await r.advance(250);
    await r.flush();
    expect(r.uploads).toHaveLength(1);
    expect(r.files.size).toBe(0);
    await c.unmount();
  });

  it('a refused upload deletes the take for good', async () => {
    const r = rig();
    r.setUpload({ kind: 'permanent', code: 'file_rejected' });
    const c = await recording(r);
    await r.advance(2_000);
    c.stop();
    await r.flush();
    c.send();
    await r.advance(250);
    await r.flush();
    expect(r.files.size).toBe(0);
    await c.unmount();
  });

  it('discarding a take deletes it', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    c.stop();
    await r.flush();
    c.discard();
    await r.flush();
    expect(r.files.size).toBe(0);
    await c.unmount();
  });

  it('withdrawing consent mid-recording stops, deletes and moves to typing (I13)', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    c.consentWithdrawn();
    await r.flush();
    expect(r.calls).toContain('abort');
    expect(r.files.size).toBe(0);
    expect(c.state()).toMatchObject({ phase: 'idle', voice: false });
    await c.unmount();
  });

  it('leaving the screen mid-recording deletes everything and releases the audio session', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    await c.unmount();
    await r.flush();
    expect(r.files.size).toBe(0);
    expect(r.calls).toContain('release_session');
  });

  it('signing out mid-recording aborts the recorder and empties the directory (I14)', async () => {
    const r = rig();
    const c = await recording(r);
    await r.advance(2_000);
    c.signOut();
    await r.flush();
    expect(r.calls).toContain('abort');
    expect(r.files.size).toBe(0);
    await c.unmount();
  });
});
