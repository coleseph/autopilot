import { CLIP_SECONDS, createSensitiveClipboard, type ClipboardDeps } from './clipboard';

jest.mock('expo-clipboard', () => ({}));
jest.mock('expo-crypto', () => ({}));

function rig(os: ClipboardDeps['os'] = 'android') {
  let now = 1_000;
  let board = '';
  let foreground = true;
  const timers: { at: number; fire: () => void }[] = [];
  const sets: { text: string; options: unknown }[] = [];
  const deps: ClipboardDeps = {
    os,
    setString: (text, options) => {
      sets.push({ text, options });
      board = text;
      return Promise.resolve(true);
    },
    getString: () => Promise.resolve(board),
    hash: (text) => Promise.resolve(`h(${text.length}:${text})`),
    now: () => now,
    isForeground: () => foreground,
    setTimer: (ms, fire) => {
      const t = { at: now + ms, fire };
      timers.push(t);
      return () => timers.splice(timers.indexOf(t), 1);
    },
  };
  const clip = createSensitiveClipboard(deps);
  return {
    clip,
    sets,
    board: () => board,
    userCopies: (text: string) => (board = text),
    background: () => (foreground = false),
    foreground: () => (foreground = true),
    async advance(ms: number) {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.fire();
      }
      await new Promise<void>((r) => {
        setImmediate(r);
      });
    },
  };
}

describe('sensitive clipboard (T-911 R7)', () => {
  it('marks the copy sensitive, local-only and expiring', async () => {
    const r = rig();
    expect(await r.clip.copy('123-45-6789')).toBe(true);
    expect(r.sets[0]?.options).toEqual({
      android: { isSensitive: true },
      ios: { localOnly: true, expiresAt: new Date(1_000 + CLIP_SECONDS * 1000) },
    });
  });

  it('clears our own clip after 120 s on Android', async () => {
    const r = rig();
    await r.clip.copy('secret-value');
    await r.advance(CLIP_SECONDS * 1000 - 1);
    expect(r.board()).toBe('secret-value');
    await r.advance(1);
    expect(r.board()).toBe('');
  });

  it("never overwrites the user's later copy", async () => {
    const r = rig();
    await r.clip.copy('secret-value');
    r.userCopies('a grocery list');
    await r.advance(CLIP_SECONDS * 1000);
    expect(r.board()).toBe('a grocery list');
    expect(r.sets).toHaveLength(1);
  });

  it('finishes a clear that fell due in the background on the next foreground', async () => {
    const r = rig();
    await r.clip.copy('secret-value');
    r.background();
    await r.advance(CLIP_SECONDS * 1000);
    expect(r.board()).toBe('secret-value');
    r.foreground();
    await r.clip.onForeground();
    expect(r.board()).toBe('');
  });

  it('does nothing on foreground before the clip is due', async () => {
    const r = rig();
    await r.clip.copy('secret-value');
    await r.clip.onForeground();
    expect(r.board()).toBe('secret-value');
  });

  it('leaves iOS to expire the item itself and never reads the pasteboard there', async () => {
    const r = rig('ios');
    await r.clip.copy('secret-value');
    await r.advance(CLIP_SECONDS * 1000);
    await r.clip.onForeground();
    expect(r.sets).toHaveLength(1);
  });

  it('restarts the timer on a second copy', async () => {
    const r = rig();
    await r.clip.copy('first-value');
    await r.advance(60_000);
    await r.clip.copy('second-value');
    await r.advance(60_000);
    expect(r.board()).toBe('second-value');
    await r.advance(60_000);
    expect(r.board()).toBe('');
  });
});
