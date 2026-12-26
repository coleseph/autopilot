/**
 * T-922 part 3: resume import on the phone. The system picker, the file system and the upload are
 * fakes (security/resume-upload.ts has its own tests); the API is a scripted fetch.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import type { RawPick, ResumeUploadDeps } from '../security/resume-upload';
import { resetTransientForTests } from '../security/transient-file';
import { show } from '../ui/test-support';
import { ImportSection } from './import-section';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

const FILE_ID = '018f0004-0000-7000-8000-000000000001';
const IMPORT_ID = '018f0005-0000-7000-8000-000000000001';
const PICK: RawPick = {
  uri: 'content://doc/1',
  name: 'cv.pdf',
  size: 90_000,
  mimeType: 'application/pdf',
};
const IMPORT = {
  id: IMPORT_ID,
  fileId: FILE_ID,
  status: 'review',
  errorCode: null,
  nameCheck: null,
  stats: { roles: 2, facts: 9, new: 9 },
  createdAt: '2026-12-25T10:00:00.000Z',
};

type Answer = { status: number; body: unknown };
const ok = (body: unknown): Answer => ({ status: 200, body });

function api(routes: Record<string, Answer>) {
  const client = new QueryClient({ now: () => 0 });
  const calls: string[] = [];
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init?: RequestInit) => {
          const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
          calls.push(key);
          const a = routes[key];
          if (a === undefined) return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve({
            ok: a.status < 400,
            status: a.status,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () => Promise.resolve(a.body),
            text: () => Promise.resolve(JSON.stringify(a.body)),
          } as Response);
        }) as unknown as typeof fetch,
      }),
  };
  const mount = (ui: ReactElement) =>
    show(
      <DataProvider client={client} transport={transport}>
        {ui}
      </DataProvider>,
    );
  return { calls, mount };
}

const ROUTES: Record<string, Answer> = {
  'POST /v1/files/uploads': ok({
    fileId: FILE_ID,
    uploadUrl: 'https://uploads.example.test/put?sig=x',
    uploadHeaders: { 'content-type': 'application/pdf' },
    expiresInSeconds: 300,
  }),
  [`POST /v1/files/${FILE_ID}/complete`]: ok({ fileId: FILE_ID, status: 'pending' }),
  [`GET /v1/files/${FILE_ID}`]: ok({
    fileId: FILE_ID,
    status: 'clean',
    purpose: 'resume',
    sizeBytes: 90_000,
  }),
  'POST /v1/experience/imports': ok(IMPORT),
  [`GET /v1/experience/imports/${IMPORT_ID}`]: ok(IMPORT),
};

function deps(opts: { pick?: RawPick | null; statuses?: number[] } = {}) {
  const files = new Set<string>();
  const uploads: string[] = [];
  const statuses = opts.statuses ?? [200];
  let n = 0;
  let seed = 1;
  const d: ResumeUploadDeps = {
    pick: () => Promise.resolve(opts.pick === undefined ? PICK : opts.pick),
    copy: (_f, to) => {
      files.add(to.slice(to.lastIndexOf('/') + 1));
      return Promise.resolve();
    },
    sizeOf: () => PICK.size ?? 0,
    createTask: (target, _u, onProgress) => ({
      uploadAsync: () => {
        uploads.push(target.uploadUrl);
        onProgress(90_000, 90_000);
        const status = statuses[Math.min(n++, statuses.length - 1)] ?? 200;
        return Promise.resolve({ status });
      },
      cancelAsync: () => Promise.resolve(),
    }),
    transient: {
      store: {
        ensureDir: () => undefined,
        list: () => [...files],
        uriOf: (name) => `file:///cache/transient/${name}`,
        remove: (name) => {
          files.delete(name);
        },
      },
      randomBytes: (k) => Uint8Array.from({ length: k }, () => seed++ % 256),
      now: () => 1_000_000,
    },
  };
  return { d, files, uploads };
}

beforeEach(() => {
  resetTransientForTests();
});

describe('Resume import (T-922 part 3)', () => {
  it('T-922 AC 1: a wrong type or an oversize file is refused before anything is sent', async () => {
    for (const [pick, text] of [
      [{ ...PICK, name: 'cv.exe', mimeType: null }, /cannot be imported/u],
      [{ ...PICK, size: 5 * 1024 * 1024 }, /larger than 4 MB/u],
    ] as const) {
      const r = api(ROUTES);
      const x = deps({ pick });
      await r.mount(<ImportSection deps={x.d} latestImportId={null} onFinished={jest.fn()} />);
      await fireEvent.press(screen.getByTestId('experience-import-pick'));
      expect(await screen.findByText(text)).toBeOnTheScreen();
      expect(r.calls).toEqual([]);
      expect(x.uploads).toEqual([]);
      expect(x.files.size).toBe(0);
    }
  });

  it('T-922 AC 1: a PDF goes up, is scanned and imported, and the bank is refreshed', async () => {
    const r = api(ROUTES);
    const x = deps();
    const onFinished = jest.fn();
    await r.mount(<ImportSection deps={x.d} latestImportId={null} onFinished={onFinished} />);
    await fireEvent.press(screen.getByTestId('experience-import-pick'));
    expect(await screen.findByTestId('import-done')).toBeOnTheScreen();
    expect(r.calls).toEqual([
      'POST /v1/files/uploads',
      `POST /v1/files/${FILE_ID}/complete`,
      `GET /v1/files/${FILE_ID}`,
      'POST /v1/experience/imports',
      `GET /v1/experience/imports/${IMPORT_ID}`,
    ]);
    expect(x.uploads).toEqual(['https://uploads.example.test/put?sig=x']);
    await waitFor(() => {
      expect(onFinished).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Resume import endings (T-922 part 3)', () => {
  it('T-922 AC 3: no copy of the resume is left after success, a refused scan or a failed upload', async () => {
    const cases: [Record<string, Answer>, number[]][] = [
      [ROUTES, [200]],
      [
        {
          ...ROUTES,
          [`GET /v1/files/${FILE_ID}`]: ok({
            fileId: FILE_ID,
            status: 'quarantined',
            purpose: 'resume',
            sizeBytes: 1,
          }),
        },
        [200],
      ],
      [ROUTES, [500, 500]],
    ];
    for (const [routes, statuses] of cases) {
      const x = deps({ statuses });
      await api(routes).mount(
        <ImportSection deps={x.d} latestImportId={null} onFinished={jest.fn()} />,
      );
      await fireEvent.press(screen.getByTestId('experience-import-pick'));
      await waitFor(() => {
        expect(screen.queryByTestId('import-progress')).toBeNull();
        expect(screen.queryByText('Choose a file')).toBeOnTheScreen();
      });
      expect(x.files.size).toBe(0);
    }
  });

  it('T-922 AC 1: a file that fails the safety scan is not imported', async () => {
    const r = api({
      ...ROUTES,
      [`GET /v1/files/${FILE_ID}`]: ok({
        fileId: FILE_ID,
        status: 'quarantined',
        purpose: 'resume',
        sizeBytes: 1,
      }),
    });
    await r.mount(<ImportSection deps={deps().d} latestImportId={null} onFinished={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('experience-import-pick'));
    expect(await screen.findByTestId('import-not-clean')).toBeOnTheScreen();
    expect(r.calls).not.toContain('POST /v1/experience/imports');
  });
});

describe('Resume import in the background (T-922 part 3)', () => {
  it('T-922 AC 2: an upload cut off in the background is retried once and the import goes on', async () => {
    const r = api(ROUTES);
    const x = deps({ statuses: [0, 200] });
    await r.mount(<ImportSection deps={x.d} latestImportId={null} onFinished={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('experience-import-pick'));
    expect(await screen.findByTestId('import-done')).toBeOnTheScreen();
    expect(x.uploads).toHaveLength(2);
    expect(x.files.size).toBe(0);
  });

  it('T-922 AC 2: after a restart an import still reading is picked up from the bank', async () => {
    const reading = { ...IMPORT, status: 'parsing', stats: null };
    const r = api({ ...ROUTES, [`GET /v1/experience/imports/${IMPORT_ID}`]: ok(reading) });
    await r.mount(
      <ImportSection deps={deps().d} latestImportId={IMPORT_ID} onFinished={jest.fn()} />,
    );
    expect(await screen.findByTestId('import-steps')).toBeOnTheScreen();
    expect(screen.getByText('Now: Finding roles and facts')).toBeOnTheScreen();
  });

  it('T-922 AC 2: an old finished import is not shown again when the screen opens', async () => {
    const r = api(ROUTES);
    const onFinished = jest.fn();
    await r.mount(
      <ImportSection deps={deps().d} latestImportId={IMPORT_ID} onFinished={onFinished} />,
    );
    await waitFor(() => {
      expect(r.calls).toContain(`GET /v1/experience/imports/${IMPORT_ID}`);
    });
    expect(screen.queryByTestId('import-done')).toBeNull();
  });
});
