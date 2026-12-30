import {
  freeRecordingBytes,
  isRecordingName,
  newRecordingTarget,
  recordingBytes,
  recordingName,
  removeRecording,
  sweepRecordings,
  type DeleteTrigger,
  type RecordingDeps,
} from './recording';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

/** A flat in-memory directory, standing in for `the recorder directory`. */
function rig(opts: { failDelete?: boolean } = {}) {
  const state = { failDelete: opts.failDelete === true, free: 500_000_000 };
  const files = new Map<string, number>();
  let seed = 0;
  const failed: DeleteTrigger[] = [];
  const deps: RecordingDeps = {
    store: {
      ensureDir: () => undefined,
      list: () => [...files.keys()],
      uriOf: (name) => `file:///cache/ExpoAudio/${name}`,
      sizeOf: (name) => files.get(name) ?? null,
      remove: (name) => {
        if (state.failDelete) throw new Error('EBUSY /cache/ExpoAudio/secret');
        files.delete(name);
      },
      freeBytes: () => state.free,
    },
    randomBytes: (n) => Uint8Array.from({ length: n }, () => (seed++ * 37) % 256),
    onDeleteFailed: (t) => failed.push(t),
  };
  /** The recorder writes the file at the target's uri. */
  const record = (bytes = 720_000) => {
    const t = newRecordingTarget(deps);
    files.set(t.name, bytes);
    return t;
  };
  return { deps, state, files, failed, record };
}

describe('T-928 recording files: names and sizes', () => {
  it('names a file with 32 hex characters and the one extension', () => {
    const name = recordingName((n) => new Uint8Array(n).fill(171));
    expect(name).toBe(`${'ab'.repeat(16)}.m4a`);
    expect(isRecordingName(name)).toBe(true);
    expect(isRecordingName('../x.m4a')).toBe(false);
    expect(isRecordingName(`${'ab'.repeat(16)}.pdf`)).toBe(false);
  });

  it('gives each take its own target inside the practice directory', () => {
    const r = rig();
    const a = newRecordingTarget(r.deps);
    const b = newRecordingTarget(r.deps);
    expect(a.name).not.toBe(b.name);
    expect(a.uri).toBe(`file:///cache/ExpoAudio/${a.name}`);
  });

  it('reports a file size, null once it is gone, and the free space', () => {
    const r = rig();
    const t = r.record(1234);
    expect(recordingBytes(t.name, r.deps)).toBe(1234);
    removeRecording(t.name, 'discarded', r.deps);
    expect(recordingBytes(t.name, r.deps)).toBeNull();
    expect(freeRecordingBytes(r.deps)).toBe(500_000_000);
  });
});

describe('T-928 recording files: names from outside are refused', () => {
  it('removeRecording will not delete by a name this module did not make', () => {
    const r = rig();
    r.record();
    expect(removeRecording('../../secret.m4a', 'discarded', r.deps)).toBe(false);
    expect(r.files.size).toBe(1);
    expect(r.failed).toEqual(['discarded']);
  });
});

describe('T-928 AC 3: every ending leaves no audio file', () => {
  const single: DeleteTrigger[] = [
    'upload_done',
    'discarded',
    'upload_failed_for_good',
    'screen_unmounted',
    'consent_withdrawn',
  ];

  it.each(single)('deletes the take when the trigger is %s', (trigger) => {
    const r = rig();
    const t = r.record();
    expect(removeRecording(t.name, trigger, r.deps)).toBe(true);
    expect(r.files.size).toBe(0);
  });

  it('sign-out empties the directory, including a take still being uploaded', () => {
    const r = rig();
    r.record();
    r.record();
    expect(sweepRecordings('sign_out', r.deps)).toBe(2);
    expect(r.files.size).toBe(0);
  });

  it('the launch sweep deletes what a crash or a kill left, whatever it is called', () => {
    const r = rig();
    r.record();
    r.files.set('left-over.tmp', 10);
    r.files.set('.hidden', 1);
    expect(sweepRecordings('launch', r.deps)).toBe(3);
    expect(r.files.size).toBe(0);
  });

  it('sweeping an empty directory deletes nothing and does not fail', () => {
    const r = rig();
    expect(sweepRecordings('launch', r.deps)).toBe(0);
  });

  it('a delete that fails is counted by trigger only, with no path or name', () => {
    const r = rig({ failDelete: true });
    const t = r.record();
    expect(removeRecording(t.name, 'discarded', r.deps)).toBe(false);
    expect(sweepRecordings('sign_out', r.deps)).toBe(0);
    expect(r.failed).toEqual(['discarded', 'sign_out']);
    expect(JSON.stringify(r.failed)).not.toContain('ExpoAudio');
    expect(r.files.size).toBe(1);
  });

  it('one file that cannot be removed does not stop the sweep of the others', () => {
    const r = rig();
    const keep = r.record();
    r.record();
    const real = r.deps.store.remove.bind(r.deps.store);
    const flaky: RecordingDeps = {
      ...r.deps,
      store: {
        ...r.deps.store,
        remove: (name) => {
          if (name === keep.name) throw new Error('busy');
          real(name);
        },
      },
    };
    expect(sweepRecordings('sign_out', flaky)).toBe(1);
    expect([...r.files.keys()]).toEqual([keep.name]);
  });
});
