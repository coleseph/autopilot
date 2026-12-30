import { RESUME_MAX_BYTES } from '@autopilot/app-client/experience';
import {
  checkPick,
  pickResume,
  resumePut,
  type PickedResume,
  type RawPick,
  type ResumeUploadDeps,
  type UploadTaskLike,
} from './resume-upload';
import { resetTransientForTests } from './transient-file';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

const TARGET = {
  fileId: '018f0004-0000-7000-8000-000000000001',
  uploadUrl: 'https://uploads.example.test/put?sig=x',
  uploadHeaders: { 'content-type': 'application/pdf' },
};

const PROMISED = 120_000;
const GOOD: RawPick = {
  uri: 'content://picker/doc/1',
  name: 'My Resume (final).PDF',
  size: PROMISED,
  mimeType: 'application/pdf',
};

/** A flat in-memory transient directory and a scripted upload task. */
function rig(statuses: readonly (number | 'throw')[] = [200], realSize: number = GOOD.size ?? 0) {
  const files = new Set<string>();
  const copies: string[] = [];
  const sent: { url: string; headers: Record<string, string> }[] = [];
  let attempt = 0;
  let seed = 1;
  const deps: ResumeUploadDeps = {
    pick: () => Promise.resolve(GOOD),
    copy: (_from, to) => {
      const name = to.slice(to.lastIndexOf('/') + 1);
      files.add(name);
      copies.push(name);
      return Promise.resolve();
    },
    sizeOf: () => realSize,
    createTask: (target, _uri, onProgress) => {
      const step = statuses[Math.min(attempt, statuses.length - 1)];
      attempt += 1;
      sent.push({ url: target.uploadUrl, headers: { ...target.uploadHeaders } });
      const task: UploadTaskLike = {
        uploadAsync: () => {
          onProgress(50, 100);
          return step === 'throw'
            ? Promise.reject(new Error('network lost'))
            : Promise.resolve({ status: step ?? 200 });
        },
        cancelAsync: () => Promise.resolve(),
      };
      return task;
    },
    transient: {
      store: {
        ensureDir: () => undefined,
        list: () => [...files],
        uriOf: (n) => `file:///cache/transient/${n}`,
        remove: (n) => {
          files.delete(n);
        },
      },
      randomBytes: (n) => Uint8Array.from({ length: n }, () => seed++ % 256),
      now: () => 1_000_000,
    },
  };
  return { deps, files, copies, sent };
}

const picked = (): PickedResume => {
  const out = checkPick(GOOD);
  if (out.status !== 'picked') throw new Error('fixture refused');
  return out.file;
};

beforeEach(() => {
  resetTransientForTests();
});

describe('resume import: the picked file (T-922)', () => {
  it('T-922 AC 1: wrong types and sizes are refused before any copy or upload', async () => {
    const refusals: [Partial<RawPick>, string][] = [
      [{ name: 'resume.exe', mimeType: null }, 'type'],
      [{ name: 'resume.pdf', mimeType: 'image/png' }, 'type'],
      [{ name: 'notes.txt', mimeType: 'text/plain' }, 'type'],
      [{ size: RESUME_MAX_BYTES + 1 }, 'size'],
      [{ size: 0 }, 'empty'],
      [{ size: null }, 'empty'],
    ];
    for (const [patch, reason] of refusals) {
      const r = rig();
      const out = await pickResume({
        ...r.deps,
        pick: () => Promise.resolve({ ...GOOD, ...patch }),
      });
      expect(out).toEqual({ status: 'refused', reason });
      expect(r.copies).toEqual([]);
      expect(r.sent).toEqual([]);
    }
  });

  it('T-922 AC 1: a PDF or Word file is accepted and only a fixed name is sent on', async () => {
    const r = rig();
    const out = await pickResume(r.deps);
    expect(out.status).toBe('picked');
    if (out.status === 'picked') {
      expect(out.file.meta).toEqual({
        filename: 'resume.pdf',
        contentType: 'application/pdf',
        sizeBytes: 120_000,
      });
    }
    const docx = await pickResume({
      ...r.deps,
      pick: () =>
        Promise.resolve({
          ...GOOD,
          name: 'cv.docx',
          mimeType: 'application/octet-stream',
        }),
    });
    expect(docx.status).toBe('picked');
    const none = await pickResume({ ...r.deps, pick: () => Promise.resolve(null) });
    expect(none).toEqual({ status: 'cancelled' });
  });

  it('T-922 AC 3: no copy of the resume is left after a successful upload', async () => {
    const r = rig([200]);
    await expect(resumePut(picked(), r.deps, () => undefined)(TARGET)).resolves.toBe(true);
    expect(r.copies).toHaveLength(1);
    expect([...r.files]).toEqual([]);
    expect(r.sent[0]?.headers).toEqual({ 'content-type': 'application/pdf' });
  });

  it('T-922 AC 3: no copy is left after a refused upload, a lost network or a failed retry', async () => {
    for (const statuses of [
      [403, 403],
      ['throw', 'throw'],
      [500, 'throw'],
    ] as const) {
      const r = rig(statuses);
      const put = resumePut(picked(), r.deps, () => undefined);
      await put(TARGET).catch(() => false);
      expect(r.copies).toHaveLength(2);
      expect([...r.files]).toEqual([]);
    }
  });

  it('T-922 AC 2: an upload cut off by the app going to the background is retried once', async () => {
    const r = rig(['throw', 200]);
    const seen: number[] = [];
    const put = resumePut(picked(), r.deps, (sent) => seen.push(sent));
    await expect(put(TARGET)).resolves.toBe(true);
    expect(r.sent).toHaveLength(2);
    expect(seen).toEqual([50, 50]);
    expect([...r.files]).toEqual([]);
  });

  it('T-922 AC 1: a copy whose real size differs from the promised one is deleted and never sent', async () => {
    for (const real of [PROMISED + 1, PROMISED - 1, RESUME_MAX_BYTES + 1, 0]) {
      const r = rig([200], real);
      await expect(resumePut(picked(), r.deps, () => undefined)(TARGET)).resolves.toBe(false);
      expect(r.sent).toEqual([]);
      expect(r.copies).toHaveLength(1);
      expect([...r.files]).toEqual([]);
    }
  });
});
