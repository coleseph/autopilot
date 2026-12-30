import {
  TRANSIENT_MAX_AGE_MS,
  TransientCleanupError,
  isTransientName,
  resetTransientForTests,
  sweepTransient,
  transientName,
  withTransientFile,
  type TransientDeps,
  type TransientKind,
} from './transient-file';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: {} }));

/** A flat in-memory directory, standing in for `<cache>/transient/`. */
function rig(opts: { failDelete?: boolean } = {}) {
  const state = { failDelete: opts.failDelete === true };
  const files = new Map<string, string>();
  let clock = 1_000_000;
  let seed = 0;
  const failed: TransientKind[] = [];
  const deps: TransientDeps = {
    store: {
      ensureDir: () => undefined,
      list: () => [...files.keys()],
      uriOf: (name) => `file:///cache/transient/${name}`,
      remove: (name) => {
        if (state.failDelete) throw new Error('EBUSY /cache/transient/secret');
        files.delete(name);
      },
    },
    randomBytes: (n) => Uint8Array.from({ length: n }, () => (seed++ * 37) % 256),
    now: () => clock,
    onDeleteFailed: (k) => failed.push(k),
  };
  const nameOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
  const write = (uri: string) => files.set(nameOf(uri), 'bytes');
  return {
    deps,
    state,
    files,
    failed,
    write,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

beforeEach(() => {
  resetTransientForTests();
});

describe('T-911 R1a transient files: every ending leaves nothing', () => {
  const kinds: TransientKind[] = ['import', 'download', 'export'];

  it.each(kinds)('deletes the %s file after success', async (kind) => {
    const r = rig();
    const out = await withTransientFile(
      kind,
      'pdf',
      (f) => {
        r.write(f.uri);
        expect(r.files.size).toBe(1);
        return Promise.resolve('done');
      },
      r.deps,
    );
    expect(out).toBe('done');
    expect(r.files.size).toBe(0);
  });

  it.each(kinds)('deletes the %s file after a failure, a cancel or a refusal', async (kind) => {
    const r = rig();
    for (const why of ['PUT failed', 'cancelled', 'refused type', 'hash mismatch']) {
      await expect(
        withTransientFile(
          kind,
          'docx',
          (f) => {
            if (why !== 'refused type' && why !== 'hash mismatch') r.write(f.uri);
            return Promise.reject(new Error(why));
          },
          r.deps,
        ),
      ).rejects.toThrow(why);
      expect(r.files.size).toBe(0);
    }
  });

  it('reports a failed delete to the screen, by kind only, with no path', async () => {
    const r = rig({ failDelete: true });
    const err = await withTransientFile(
      'import',
      'pdf',
      (f) => {
        r.write(f.uri);
        return Promise.resolve();
      },
      r.deps,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientCleanupError);
    expect((err as Error).message).not.toMatch(/cache|transient\/|[0-9a-f]{32}/u);
    expect(r.failed).toEqual(['import']);
  });
});

describe('T-911 R1a names', () => {
  it('are 32 hex characters and an allow-listed extension, never the person’s file name', () => {
    const r = rig();
    for (let i = 0; i < 20; i++)
      expect(isTransientName(transientName('pdf', r.deps.randomBytes))).toBe(true);
    expect(isTransientName('Jane Doe resume.pdf')).toBe(false);
    expect(isTransientName('../0123456789abcdef0123456789abcdef.pdf')).toBe(false);
    expect(() => transientName('exe' as 'pdf', r.deps.randomBytes)).toThrow('Refused extension.');
  });
});

describe('T-911 R1a sweep', () => {
  it('empties the directory at start, whatever an earlier killed run left', async () => {
    const r = rig();
    r.files.set('0123456789abcdef0123456789abcdef.pdf', 'left by a killed run');
    r.files.set('Jane Doe.pdf', 'a library copy');
    expect(await sweepTransient('start', r.deps)).toBe(2);
    expect(r.files.size).toBe(0);
  });

  it('keeps a file in use when a screen opens, then cancels its upload before deleting it after 15 minutes', async () => {
    const r = rig();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const running = withTransientFile(
      'import',
      'pdf',
      async (f) => {
        r.write(f.uri);
        f.onCancel(() => {
          order.push(r.files.size === 1 ? 'cancel-before-delete' : 'cancel-after-delete');
          release();
          return Promise.resolve();
        });
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      r.deps,
    );
    r.files.set('ffffffffffffffffffffffffffffffff.zip', 'stale');
    expect(await sweepTransient('screen', r.deps)).toBe(1);
    expect(r.files.size).toBe(1);
    r.tick(TRANSIENT_MAX_AGE_MS);
    expect(await sweepTransient('screen', r.deps)).toBe(1);
    expect(order).toEqual(['cancel-before-delete']);
    expect(r.files.size).toBe(0);
    await running;
    expect(r.files.size).toBe(0);
  });

  it('cancels running work and empties the directory when the session ends', async () => {
    const r = rig();
    const cancel = jest.fn(() => Promise.resolve());
    let release: () => void = () => undefined;
    const running = withTransientFile(
      'download',
      'pdf',
      async (f) => {
        r.write(f.uri);
        f.onCancel(cancel);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      r.deps,
    );
    expect(await sweepTransient('session_end', r.deps)).toBe(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(r.files.size).toBe(0);
    release();
    await running;
  });

  it('leaves the owner to delete and report when a sweep could not remove an expired file', async () => {
    const r = rig();
    let release: () => void = () => undefined;
    const running = withTransientFile(
      'import',
      'pdf',
      (f) => {
        r.write(f.uri);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      r.deps,
    );
    r.tick(TRANSIENT_MAX_AGE_MS);
    r.state.failDelete = true;
    expect(await sweepTransient('screen', r.deps)).toBe(0);
    expect(r.files.size).toBe(1);
    release();
    await expect(running).rejects.toBeInstanceOf(TransientCleanupError);
    expect(r.failed).toEqual(['import', 'import']);
  });
});

/** A fake native half: share grants a read on the URI, revoke takes it back. */
function nativeFake() {
  const grants = new Set<string>();
  const calls: string[] = [];
  return {
    grants,
    calls,
    native: {
      protectUnlessOpen: (uri: string) => {
        calls.push(`protect ${uri.slice(-4)}`);
        return Promise.resolve();
      },
      share: (uri: string) => {
        grants.add(uri);
        calls.push('share');
        return Promise.resolve();
      },
      revoke: (uri: string) => {
        if (grants.delete(uri)) calls.push('revoke');
        return Promise.resolve();
      },
    },
  };
}

describe('T-911 R1a share and upload protection', () => {
  it('on Android keeps a shared file and its grant until the 15-minute sweep revokes, then deletes', async () => {
    const r = rig();
    const n = nativeFake();
    const deps = { ...r.deps, native: n.native, platform: 'android' as const };
    await withTransientFile(
      'download',
      'pdf',
      async (f) => {
        r.write(f.uri);
        await f.share('application/pdf');
      },
      deps,
    );
    expect(r.files.size).toBe(1);
    expect(n.grants.size).toBe(1);
    expect(await sweepTransient('screen', deps)).toBe(0);
    expect(n.grants.size).toBe(1);
    r.tick(TRANSIENT_MAX_AGE_MS);
    expect(await sweepTransient('screen', deps)).toBe(1);
    expect(n.grants.size).toBe(0);
    expect(r.files.size).toBe(0);
    expect(n.calls).toEqual(['share', 'revoke']);
  });

  it('on Android revokes a shared file’s grant when the session ends', async () => {
    const r = rig();
    const n = nativeFake();
    const deps = { ...r.deps, native: n.native, platform: 'android' as const };
    await withTransientFile(
      'download',
      'pdf',
      async (f) => {
        r.write(f.uri);
        await f.share('application/pdf');
      },
      deps,
    );
    await sweepTransient('session_end', deps);
    expect(n.grants.size).toBe(0);
    expect(r.files.size).toBe(0);
  });

  it('on iOS deletes the file once the share sheet closes', async () => {
    const r = rig();
    const n = nativeFake();
    const deps = { ...r.deps, native: n.native, platform: 'ios' as const };
    await withTransientFile(
      'download',
      'pdf',
      async (f) => {
        r.write(f.uri);
        await f.share('application/pdf');
      },
      deps,
    );
    expect(r.files.size).toBe(0);
  });

  it('protects the upload file on iOS only, and refuses to share where the module is missing', async () => {
    const r = rig();
    const n = nativeFake();
    for (const platform of ['ios', 'android'] as const) {
      await withTransientFile('import', 'pdf', (f) => f.protectForUpload(), {
        ...r.deps,
        native: n.native,
        platform,
      });
    }
    expect(n.calls).toEqual(['protect .pdf']);
    await expect(
      withTransientFile('download', 'pdf', (f) => f.share('application/pdf'), {
        ...r.deps,
        native: null,
        platform: 'ios',
      }),
    ).rejects.toThrow('Not available here.');
  });
});
