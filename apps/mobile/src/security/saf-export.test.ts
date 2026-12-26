/** T-932 AC 2 on Android: the export goes straight into the picked document; the app keeps none. */
import {
  ExportSaveError,
  SAF_CHUNK,
  openDownload,
  saveToPickedDocument,
  type ChunkReader,
  type SafDeps,
} from './saf-export';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), FileMode: {} }));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const URL_ = 'https://exports.s3.amazonaws.com/a.zip?X-Amz-Signature=x';

/** A body handed out in the given pieces, optionally breaking off after `failAfter` of them. */
function body(
  pieces: readonly Uint8Array[],
  failAfter?: number,
): ChunkReader & { cancelled: boolean } {
  let i = 0;
  const r = {
    cancelled: false,
    read: () => {
      if (failAfter !== undefined && i === failAfter) return Promise.reject(new Error('reset'));
      const value = pieces[i++];
      return Promise.resolve(
        value === undefined ? { done: true as const } : { done: false as const, value },
      );
    },
    cancel: () => {
      r.cancelled = true;
      return Promise.resolve();
    },
  };
  return r;
}

function rig(opts: { cancel?: boolean; reader?: ChunkReader | { status: number } } = {}) {
  const writes: number[] = [];
  const written: number[] = [];
  const doc = { closed: false, removed: false, names: [] as string[] };
  let opened = 0;
  const deps: SafDeps = {
    createDocument: (name) => {
      doc.names.push(name);
      if (opts.cancel === true) return Promise.resolve(null);
      return Promise.resolve({
        write: (bytes) => {
          writes.push(bytes.length);
          written.push(...bytes);
          return Promise.resolve();
        },
        close: () => {
          doc.closed = true;
        },
        remove: () => {
          doc.removed = true;
        },
      });
    },
    open: () => {
      opened += 1;
      return Promise.resolve(opts.reader ?? body([]));
    },
  };
  return { deps, doc, writes, written, opened: () => opened };
}

const bytes = (n: number, seed: number) =>
  Uint8Array.from({ length: n }, (_, i) => (i + seed) % 251);

describe('T-932 AC 2: Android saves the export into the picked document', () => {
  it('the download refuses redirects and sends no credentials', async () => {
    const { fetch } = jest.requireMock<{ fetch: jest.Mock }>('expo/fetch');
    fetch.mockResolvedValueOnce({ ok: false, status: 403, body: null });
    await expect(openDownload(URL_)).resolves.toEqual({ status: 403 });
    expect(fetch).toHaveBeenCalledWith(URL_, { credentials: 'omit', redirect: 'error' });
  });

  it('T-932 AC 2: streams the whole archive into the picked document in slices of at most 64 KB', async () => {
    const pieces = [bytes(SAF_CHUNK * 2 + 10, 1), bytes(5, 2), bytes(SAF_CHUNK, 3)];
    const r = rig({ reader: body(pieces) });
    await expect(saveToPickedDocument(URL_, 'autopilot-export.zip', r.deps)).resolves.toBe('saved');
    expect(r.written).toEqual(pieces.flatMap((p) => [...p]));
    expect(Math.max(...r.writes)).toBeLessThanOrEqual(SAF_CHUNK);
    expect(r.doc).toMatchObject({ closed: true, removed: false });
  });

  it('T-932 AC 2: a cancelled folder picker downloads nothing and creates nothing', async () => {
    const r = rig({ cancel: true });
    await expect(saveToPickedDocument(URL_, 'autopilot-export.zip', r.deps)).resolves.toBe(
      'cancelled',
    );
    expect(r.opened()).toBe(0);
  });

  it('T-932 AC 2: a download that breaks off deletes the half-written document', async () => {
    const reader = body([bytes(10, 1), bytes(10, 2)], 1);
    const r = rig({ reader });
    await expect(saveToPickedDocument(URL_, 'autopilot-export.zip', r.deps)).rejects.toEqual(
      new ExportSaveError('interrupted'),
    );
    expect(r.doc).toMatchObject({ closed: true, removed: true });
    expect(reader.cancelled).toBe(true);
  });

  it('a refused download (an expired link) writes nothing and deletes the document', async () => {
    const r = rig({ reader: { status: 403 } });
    await expect(saveToPickedDocument(URL_, 'autopilot-export.zip', r.deps)).rejects.toEqual(
      new ExportSaveError('refused'),
    );
    expect(r.writes).toEqual([]);
    expect(r.doc.removed).toBe(true);
  });
});
