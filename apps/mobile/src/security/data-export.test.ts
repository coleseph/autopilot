/** T-932 AC 2: saving an export leaves no copy in the app, on either platform. */
import { ExportSaveError, exportFileName, saveExport, type ExportSaverDeps } from './data-export';
import { resetTransientForTests, type TransientDeps } from './transient-file';

jest.mock('expo-file-system', () => ({
  Directory: jest.fn(),
  File: jest.fn(),
  FileMode: {},
  Paths: {},
}));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const LINK = 'https://exports.s3.amazonaws.com/a.zip?X-Amz-Signature=x';
const allowAll = () => true;

/** `<cache>/transient/` in memory, the iOS picker, and the Android SAF side, all recorded. */
function rig(
  platform: 'ios' | 'android',
  opts: { picked?: boolean; failDownload?: boolean; pickerRefuses?: boolean } = {},
) {
  const files = new Map<string, string>();
  const calls: string[] = [];
  let seed = 0;
  const nameOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
  const transient: TransientDeps = {
    store: {
      ensureDir: () => undefined,
      list: () => [...files.keys()],
      uriOf: (name) => `file:///cache/transient/${name}`,
      remove: (name) => {
        files.delete(name);
      },
    },
    randomBytes: (n) => Uint8Array.from({ length: n }, () => seed++ % 256),
    now: () => 1_000_000,
    platform,
    native: {
      protectUnlessOpen: () => Promise.resolve(),
      share: () => Promise.resolve(),
      revoke: () => Promise.resolve(),
      exportFile: (uri) => {
        calls.push(`picker ${files.has(nameOf(uri)) ? 'with file' : 'without file'}`);
        if (opts.pickerRefuses === true)
          return Promise.reject(new Error('transient file: refused'));
        return Promise.resolve(opts.picked ?? true);
      },
    },
  };
  const deps: ExportSaverDeps = {
    platform,
    transient,
    saf: {
      createDocument: (name) => {
        calls.push(`saf ${name}`);
        return Promise.resolve(null);
      },
      open: () => Promise.reject(new Error('not reached')),
    },
    downloadTo: (url, uri) => {
      calls.push('download');
      if (opts.failDownload === true) return Promise.reject(new Error('timed out'));
      files.set(nameOf(uri), 'archive');
      return Promise.resolve();
    },
    now: () => new Date('2026-12-25T21:00:00.000Z'),
  };
  return { deps, files, calls };
}

beforeEach(() => {
  resetTransientForTests();
});

describe('T-932 AC 2: the export leaves no copy in the app', () => {
  it.each([true, false])(
    'T-932 AC 2: on iOS the picker gets the transient file, which is gone once it closes (picked: %s)',
    async (picked) => {
      const r = rig('ios', { picked });
      await expect(saveExport(LINK, allowAll, r.deps)).resolves.toBe(
        picked ? 'saved' : 'cancelled',
      );
      expect(r.calls).toEqual(['download', 'picker with file']);
      expect(r.files.size).toBe(0);
    },
  );

  it('T-932 AC 2: on iOS a failed download leaves no file and opens no picker', async () => {
    const r = rig('ios', { failDownload: true });
    await expect(saveExport(LINK, allowAll, r.deps)).rejects.toEqual(
      new ExportSaveError('interrupted'),
    );
    expect(r.calls).toEqual(['download']);
    expect(r.files.size).toBe(0);
  });

  it('T-932 AC 2: on iOS a picker that refuses (one already open) still leaves no file', async () => {
    const r = rig('ios', { pickerRefuses: true });
    await expect(saveExport(LINK, allowAll, r.deps)).rejects.toThrow('transient file: refused');
    expect(r.calls).toEqual(['download', 'picker with file']);
    expect(r.files.size).toBe(0);
  });

  it('T-932 AC 2: on Android the export goes to the picked document and never to an app file', async () => {
    const r = rig('android');
    await expect(saveExport(LINK, allowAll, r.deps)).resolves.toBe('cancelled');
    expect(r.calls).toEqual(['saf autopilot-export-2026-12-25.zip']);
    expect(r.files.size).toBe(0);
  });

  it('a link the build does not allow is never fetched', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const r = rig(platform);
      await expect(saveExport(LINK, () => false, r.deps)).rejects.toEqual(
        new ExportSaveError('refused'),
      );
      expect(r.calls).toEqual([]);
    }
  });

  it('names the saved file by date only', () => {
    expect(exportFileName(new Date('2026-01-02T23:59:00.000Z'))).toBe(
      'autopilot-export-2026-01-02.zip',
    );
  });
});
