import { fileFirstRun, MARKER_NAME, MARKER_TEXT, markerFile } from './first-run';

// A small in-memory stand-in for expo-file-system's File: it records where each file was made.
const mockDisk = new Map<string, string>();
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
      if (mockDisk.has(this.uri)) throw new Error('exists');
      mockDisk.set(this.uri, '');
    }
    write(text: string): Promise<void> {
      if (!mockDisk.has(this.uri)) return Promise.reject(new Error('missing'));
      mockDisk.set(this.uri, text);
      return Promise.resolve();
    }
  }
  return {
    File,
    Paths: {
      cache: { uri: 'file:///app/Library/Caches/' },
      document: { uri: 'file:///app/Documents/' },
    },
  };
});

describe('first-run marker (T-910 section 7)', () => {
  beforeEach(() => {
    mockDisk.clear();
  });

  it('a fresh install is not marked, and marking writes only the fixed text', async () => {
    const firstRun = fileFirstRun();
    expect(await firstRun.isMarked()).toBe(false);
    await firstRun.mark();
    expect(await firstRun.isMarked()).toBe(true);
    expect([...mockDisk.entries()]).toEqual([[markerFile().uri, MARKER_TEXT]]);
    // Marking twice is harmless.
    await firstRun.mark();
    expect([...mockDisk.values()]).toEqual([MARKER_TEXT]);
  });

  it('the marker lives in the cache directory, which no backup includes', () => {
    expect(markerFile().uri).toBe(`file:///app/Library/Caches/${MARKER_NAME}`);
    expect(markerFile().uri.startsWith('file:///app/Documents/')).toBe(false);
  });

  it('a purged cache reads as a reinstall, so the app wipes rather than reuse a token', async () => {
    const firstRun = fileFirstRun();
    await firstRun.mark();
    mockDisk.clear();
    expect(await firstRun.isMarked()).toBe(false);
  });
});
