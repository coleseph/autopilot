/**
 * T-811: stand-ins for the three Next modules a server action touches. A test file wires them with
 * three one-line `vi.mock` calls (see harness.ts), so the action under test runs unchanged.
 */
import { vi } from 'vitest';

/** What `redirect()` throws in Next: the test reads the target from it. */
export class Redirected extends Error {
  constructor(readonly url: string) {
    super(`redirect to ${url}`);
    this.name = 'Redirected';
  }
}

export class NotFound extends Error {
  constructor() {
    super('not found');
    this.name = 'NotFound';
  }
}

/** The request's cookies; the harness sets them (session and CSRF) for the signed-in visitor. */
export const jar = new Map<string, string>();

export const revalidated: string[] = [];

export const headersModule = {
  cookies: () =>
    Promise.resolve({
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
    }),
  headers: () => Promise.resolve(new Headers()),
};

export const navigationModule = {
  redirect: (url: string): never => {
    throw new Redirected(url);
  },
  permanentRedirect: (url: string): never => {
    throw new Redirected(url);
  },
  notFound: (): never => {
    throw new NotFound();
  },
};

export const cacheModule = {
  revalidatePath: vi.fn((path: string) => void revalidated.push(path)),
  revalidateTag: vi.fn(),
};
