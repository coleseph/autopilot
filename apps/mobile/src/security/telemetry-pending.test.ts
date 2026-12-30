import type { ClientEvent } from '@autopilot/contracts';
import {
  PENDING_MAX_BYTES,
  PENDING_NAME,
  pendingFile,
  savePendingCrash,
  takePendingCrash,
} from './telemetry-pending';

// An in-memory stand-in for expo-file-system's File, with the synchronous calls the module uses.
const mockDisk = new Map<string, string>();
const mockLocked = { on: false };
jest.mock('expo-file-system', () => {
  class File {
    readonly uri: string;
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}${name}`;
    }
    get exists(): boolean {
      return mockDisk.has(this.uri);
    }
    create(): void {
      mockDisk.set(this.uri, '');
    }
    writeSync(text: string): void {
      mockDisk.set(this.uri, text);
    }
    textSync(): string {
      if (mockLocked.on) throw new Error('protected data unavailable');
      const t = mockDisk.get(this.uri);
      if (t === undefined) throw new Error('missing');
      return t;
    }
    delete(): void {
      mockDisk.delete(this.uri);
    }
  }
  return { File, Paths: { cache: { uri: 'file:///app/Library/Caches/' } } };
});

type Crash = Extract<ClientEvent, { name: 'app.crash' }>;
const CRASH: Crash = {
  name: 'app.crash',
  at: 4000,
  platform: 'ios',
  osMajor: 18,
  appVersion: '1.0.0',
  buildId: '0123456789ab',
  kind: 'js_fatal',
  errorClass: 'TypeError',
  screen: 'index',
  uptimeMs: 4000,
  frames: [{ b: 0, l: 1, c: 1042 }],
  restarted: false,
};

beforeEach(() => {
  mockDisk.clear();
  mockLocked.on = false;
});

describe('the pending crash file (T-936 D5)', () => {
  it('lives in the cache directory and round-trips once, marked restarted, then is gone', () => {
    expect(pendingFile().uri).toBe(`file:///app/Library/Caches/${PENDING_NAME}`);
    expect(savePendingCrash(CRASH)).toBe(true);
    expect(takePendingCrash()).toEqual({ ...CRASH, restarted: true });
    expect(mockDisk.size).toBe(0);
    expect(takePendingCrash()).toBeNull();
  });

  it('holds one record: a second crash overwrites the first, never appends', () => {
    savePendingCrash(CRASH);
    savePendingCrash({ ...CRASH, uptimeMs: 9 });
    expect([...mockDisk.values()]).toHaveLength(1);
    expect(takePendingCrash()?.uptimeMs).toBe(9);
  });

  it('writes only what the contract accepts, and at most 4 KB', () => {
    expect(savePendingCrash({ ...CRASH, errorClass: 'Boom' } as unknown as Crash)).toBe(false);
    const frames = Array.from({ length: 50 }, () => ({ b: 9, l: 9_999_999, c: 999_999 }));
    const big = { ...CRASH, frames };
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(PENDING_MAX_BYTES);
    expect(savePendingCrash(big)).toBe(true);
    expect(mockDisk.size).toBe(1);
  });

  it('a damaged or oversized file is deleted and read as nothing, so it never loops', () => {
    mockDisk.set(pendingFile().uri, '{not json');
    expect(takePendingCrash()).toBeNull();
    expect(mockDisk.size).toBe(0);
    mockDisk.set(pendingFile().uri, JSON.stringify({ ...CRASH, message: 'leaked text' }));
    expect(takePendingCrash()).toBeNull();
    mockDisk.set(pendingFile().uri, 'x'.repeat(PENDING_MAX_BYTES + 1));
    expect(takePendingCrash()).toBeNull();
    expect(mockDisk.size).toBe(0);
  });

  it('T-911 R1a: an unreadable file (a background launch while locked) is kept for the next launch', () => {
    savePendingCrash(CRASH);
    mockLocked.on = true;
    expect(takePendingCrash()).toBeNull();
    expect(mockDisk.size).toBe(1);
    mockLocked.on = false;
    expect(takePendingCrash()).toEqual({ ...CRASH, restarted: true });
  });
});
