import { describe, expect, it } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  MIN_FREE_BYTES,
  SILENCE_DB,
  UPLOAD_BACKOFF_MS,
  classifyUploadFailure,
  initial,
  messageText,
  reduce,
  type Effect,
  type Event,
  type Gate,
  type State,
} from './recorder-machine.js';

const OK: Gate = { available: true, consented: true, permission: 'granted', freeBytes: 500e6 };
const LOUD = -20;

/** Runs events in order and returns the last state and every effect seen. */
function run(events: Event[], from: State = initial) {
  let state = from;
  const effects: Effect[] = [];
  for (const e of events) {
    const s = reduce(state, e);
    state = s.state;
    effects.push(...s.effects);
  }
  return { state, effects };
}
const types = (effects: Effect[]) => effects.map((e) => e.type);
const start = (g: Gate = OK): Event => ({ type: 'record', gate: g, nowMs: 0 });
const talk = (ms: number): Event[] => [
  { type: 'tick', nowMs: 500, levelDb: LOUD },
  { type: 'tick', nowMs: ms, levelDb: LOUD },
];
/** Records for `ms` with sound, then applies `then`, then reports a good file. */
const take = (ms: number, then: Event, valid = true, sizeBytes = 100_000) =>
  run([start(), ...talk(ms), then, { type: 'finalized', valid, sizeBytes }]);

describe('T-928 AC 1: recording needs voice available, consent and the microphone', () => {
  const combos = [true, false].flatMap((available) =>
    [true, false].flatMap((consented) =>
      (['granted', 'denied'] as const).map((permission) => ({ available, consented, permission })),
    ),
  );
  it.each(combos)('available=$available consented=$consented permission=$permission', (c) => {
    const { state, effects } = run([start({ ...c, freeBytes: 500e6 })]);
    const allThree = c.available && c.consented && c.permission === 'granted';
    expect(state.phase === 'recording').toBe(allThree);
    expect(types(effects).includes('start_recorder')).toBe(allThree);
    if (!allThree) expect(state).toMatchObject({ phase: 'idle', voice: false });
  });

  it('asks for the microphone only when it is not decided yet, then goes on if it is granted', () => {
    const first = run([start({ ...OK, permission: 'undetermined' })]);
    expect(first.state.phase).toBe('asking_permission');
    expect(types(first.effects)).toEqual(['ask_permission']);
    const granted = run([{ type: 'permission_result', gate: OK, nowMs: 0 }], first.state);
    expect(granted.state.phase).toBe('recording');
    const denied = run(
      [{ type: 'permission_result', gate: { ...OK, permission: 'denied' }, nowMs: 0 }],
      first.state,
    );
    expect(denied.state).toMatchObject({ phase: 'idle', voice: false, notice: { key: 'mic_off' } });
  });

  it('does not ask for the microphone while voice is off or unavailable', () => {
    for (const g of [
      { ...OK, consented: false },
      { ...OK, available: false },
    ]) {
      const out = run([start({ ...g, permission: 'undetermined' })]);
      expect(types(out.effects)).not.toContain('ask_permission');
    }
  });

  it('announces the start and the stop so a screen reader knows the microphone is on', () => {
    const { effects } = run([start(), { type: 'stop' }]);
    expect(effects.filter((e) => e.type === 'announce')).toHaveLength(2);
  });
});

describe('T-928 AC 2: every interruption ends in a usable answer or a clear message', () => {
  it('I1 a call stops and keeps what was said, offered for replay or send', () => {
    const { state } = take(42_000, { type: 'interruption', kind: 'call' });
    expect(state).toMatchObject({
      phase: 'review',
      durationMs: 42_000,
      notice: { key: 'stopped_call', seconds: 42 },
    });
    if (state.phase === 'review' && state.notice)
      expect(messageText(state.notice)).toBe(
        'Recording stopped for a call. You can send the 42 seconds you recorded, or record again.',
      );
  });

  it('I2 a headphone change keeps recording and says which microphone is in use', () => {
    const { state } = run([start(), { type: 'route_changed', device: 'AirPods' }]);
    expect(state).toMatchObject({
      phase: 'recording',
      notice: { key: 'route_changed', device: 'AirPods' },
    });
  });

  it('I2 a recorder error right after a route change is handled as an interruption', () => {
    const { state } = take(30_000, { type: 'recorder_error' }, true);
    expect(state).toMatchObject({ phase: 'review', notice: null });
    const after = run([
      start(),
      ...talk(30_000),
      { type: 'route_changed', device: 'x' },
      { type: 'recorder_error' },
      { type: 'finalized', valid: true, sizeBytes: 1 },
    ]);
    expect(after.state).toMatchObject({ phase: 'review', notice: { key: 'stopped_call' } });
  });

  it('I3 and I4 leaving the app or locking the screen stops and keeps the take', () => {
    const { state } = take(12_000, { type: 'interruption', kind: 'background' });
    expect(state).toMatchObject({ phase: 'review', notice: { key: 'stopped_background' } });
  });

  it('I5 too little storage before starting sends the user to the text field', () => {
    const { state, effects } = run([start({ ...OK, freeBytes: MIN_FREE_BYTES - 1 })]);
    expect(state).toMatchObject({ phase: 'idle', voice: false, notice: { key: 'low_storage' } });
    expect(types(effects)).not.toContain('start_recorder');
  });

  it('I5 a write error mid-recording keeps a valid file, or asks to type if there is none', () => {
    const usable = take(20_000, { type: 'interruption', kind: 'storage' });
    expect(usable.state).toMatchObject({ phase: 'review', notice: { key: 'stopped_storage' } });
    const broken = take(20_000, { type: 'interruption', kind: 'storage' }, false);
    expect(broken.state).toMatchObject({
      phase: 'idle',
      voice: false,
      notice: { key: 'low_storage' },
    });
    expect(types(broken.effects)).toContain('delete_file');
  });

  it('I6 the 3-minute limit stops by itself, with a warning 10 seconds before', () => {
    const warn = run([start(), { type: 'tick', nowMs: 170_000, levelDb: LOUD }]);
    expect(warn.state).toMatchObject({ phase: 'recording', warned: true });
    expect(warn.effects).toContainEqual({ type: 'announce', text: '10 seconds left' });
    const end = run([
      start(),
      { type: 'tick', nowMs: 1_000, levelDb: LOUD },
      { type: 'tick', nowMs: 181_000, levelDb: LOUD },
    ]);
    expect(end.state).toMatchObject({ phase: 'finalizing', reason: 'limit', elapsedMs: 180_000 });
    expect(types(end.effects)).toContain('stop_recorder');
    const done = run([{ type: 'finalized', valid: true, sizeBytes: 700_000 }], end.state);
    expect(done.state).toMatchObject({ phase: 'review', notice: { key: 'stopped_limit' } });
  });

  it('I7 a file over 8 MB is refused with a way to record a shorter answer', () => {
    const { state, effects } = take(60_000, { type: 'stop' }, true, MAX_UPLOAD_BYTES + 1);
    expect(state).toMatchObject({ phase: 'idle', voice: true, notice: { key: 'too_large' } });
    expect(types(effects)).toContain('delete_file');
  });

  it('I8 microphone access revoked during recording moves to typing and deletes the take', () => {
    const { state, effects } = run([start(), ...talk(5_000), { type: 'permission_revoked' }]);
    expect(state).toMatchObject({ phase: 'idle', voice: false, notice: { key: 'mic_off' } });
    expect(types(effects)).toEqual(expect.arrayContaining(['abort_recorder', 'delete_file']));
  });

  it('I9 a silent take asks to check the microphone, and nothing is kept', () => {
    const quiet: Event[] = [
      { type: 'tick', nowMs: 500, levelDb: SILENCE_DB - 10 },
      { type: 'tick', nowMs: 5_000, levelDb: SILENCE_DB - 5 },
    ];
    const { state, effects } = run([start(), ...quiet, { type: 'stop' }]);
    expect(state).toMatchObject({ phase: 'idle', voice: true, notice: { key: 'silent' } });
    expect(types(effects)).toContain('delete_file');
  });

  it('a take under one second is too short, whatever stopped it', () => {
    const { state } = run([
      start(),
      { type: 'tick', nowMs: 400, levelDb: LOUD },
      { type: 'stop' },
      { type: 'finalized', valid: true, sizeBytes: 9_000 },
    ]);
    expect(state).toMatchObject({ phase: 'idle', notice: { key: 'too_short' } });
  });

  it('I10 a crash leaves nothing for the machine to do: the next launch starts from idle', () => {
    expect(initial).toMatchObject({ phase: 'idle', notice: null });
  });

  it('I11 network trouble retries 3 times with backoff, then offers Retry with the file kept', () => {
    let s = run([
      start(),
      ...talk(10_000),
      { type: 'stop' },
      { type: 'finalized', valid: true, sizeBytes: 5 },
      { type: 'send' },
    ]);
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      s = run([{ type: 'upload_result', result: { kind: 'transient' } }], s.state);
      const up = s.effects.find((e) => e.type === 'upload');
      if (up?.type === 'upload') waits.push(up.afterMs);
    }
    expect(waits).toEqual([...UPLOAD_BACKOFF_MS]);
    const failed = run([{ type: 'upload_result', result: { kind: 'transient' } }], s.state);
    expect(failed.state).toMatchObject({ phase: 'upload_failed', notice: { key: 'upload_retry' } });
    expect(types(failed.effects)).not.toContain('delete_file');
    expect(run([{ type: 'send' }], failed.state).state).toMatchObject({
      phase: 'uploading',
      attempt: 0,
    });
  });

  it('I12 a refusal for good deletes the file and moves to typing, by error code', () => {
    const uploading: State = { phase: 'uploading', durationMs: 9_000, attempt: 0 };
    const cases = [
      ['voice_consent_required', 'voice_off'],
      ['voice_unavailable', 'voice_unavailable'],
      ['invalid_file', 'upload_refused'],
      [undefined, 'upload_refused'],
    ] as const;
    for (const [code, key] of cases) {
      const { state, effects } = run(
        [{ type: 'upload_result', result: { kind: 'permanent', ...(code ? { code } : {}) } }],
        uploading,
      );
      expect(state).toMatchObject({ phase: 'idle', voice: false, notice: { key } });
      expect(types(effects)).toContain('delete_file');
    }
  });

  it('I13 consent withdrawn elsewhere stops voice, in review as well as while recording', () => {
    const rec = run([start(), ...talk(5_000), { type: 'consent_withdrawn' }]);
    expect(rec.state).toMatchObject({ phase: 'idle', voice: false, notice: { key: 'voice_off' } });
    expect(types(rec.effects)).toContain('delete_file');
    const review: State = { phase: 'review', durationMs: 9_000, notice: null };
    const inReview = run([{ type: 'consent_withdrawn' }], review);
    expect(inReview.state).toMatchObject({ phase: 'idle', voice: false });
    expect(types(inReview.effects)).toContain('delete_file');
  });

  it('I14 sign-out aborts the recorder and deletes every file, from any phase', () => {
    const phases: State[] = [
      { phase: 'review', durationMs: 5_000, notice: null },
      { phase: 'uploading', durationMs: 5_000, attempt: 1 },
      run([start()]).state,
    ];
    for (const from of phases) {
      const { state, effects } = run([{ type: 'sign_out' }], from);
      expect(state).toEqual(initial);
      expect(types(effects)).toEqual(['abort_recorder', 'delete_all_files']);
    }
  });
});

describe('the rest of the voice flow', () => {
  it('a good upload ends the answer and deletes the file', () => {
    const { state, effects } = run([{ type: 'upload_result', result: { kind: 'ok' } }], {
      phase: 'uploading',
      durationMs: 1,
      attempt: 0,
    });
    expect(state.phase).toBe('sent');
    expect(types(effects)).toEqual(['delete_file']);
  });

  it('discarding a take deletes it; leaving the screen deletes everything', () => {
    const review: State = { phase: 'review', durationMs: 5_000, notice: null };
    expect(types(run([{ type: 'discard' }], review).effects)).toEqual(['delete_file']);
    expect(types(run([{ type: 'unmount' }], review).effects)).toEqual([
      'abort_recorder',
      'delete_all_files',
    ]);
  });

  it('ignores events that do not fit the phase (a second Record press, a late tick)', () => {
    const rec = run([start()]).state;
    expect(run([start()], rec).state).toBe(rec);
    expect(run([{ type: 'tick', nowMs: 5, levelDb: LOUD }], initial).state).toBe(initial);
    expect(run([{ type: 'send' }], initial).state).toBe(initial);
  });

  it('classifies a failed upload: network and 5xx retry, 4xx does not', () => {
    expect(classifyUploadFailure({ network: true })).toBe('transient');
    expect(classifyUploadFailure({ status: 503 })).toBe('transient');
    expect(classifyUploadFailure({ status: 403 })).toBe('permanent');
    expect(classifyUploadFailure({ status: 400 })).toBe('permanent');
  });

  it('has words for every message the machine can produce', () => {
    for (const key of [
      'stopped_call',
      'stopped_background',
      'stopped_limit',
      'stopped_storage',
      'route_changed',
      'low_storage',
      'too_short',
      'too_large',
      'mic_off',
      'silent',
      'upload_retry',
      'voice_off',
      'voice_unavailable',
      'upload_refused',
      'recorder_failed',
    ] as const)
      expect(messageText({ key }).length).toBeGreaterThan(5);
  });
});
