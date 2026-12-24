// Planted bad transports (T-904 D4): each breaks one rule of the contract, and the package's tests
// assert the matching case fails, so the cases are proved able to fail.
import type { MakeHarness } from './contract.js';
import { fakeBearerHarness, type Quirk } from './fake-bearer.js';

export const PLANTED: Readonly<Record<Quirk, { breaks: string; make: MakeHarness }>> = {
  dropTraceparent: {
    breaks: 'traceparent',
    make: (c) => fakeBearerHarness(c, 'dropTraceparent'),
  },
  cookieAsBearer: {
    breaks: 'credentials match the transport kind',
    make: (c) => fakeBearerHarness(c, 'cookieAsBearer'),
  },
  refreshTwice: {
    breaks: '100 concurrent calls',
    make: (c) => fakeBearerHarness(c, 'refreshTwice'),
  },
  retryForever: {
    breaks: 'a 401 means signed out',
    make: (c) => fakeBearerHarness(c, 'retryForever'),
  },
  acceptForeignGrant: {
    breaks: 'a grant applies to one call only',
    make: (c) => fakeBearerHarness(c, 'acceptForeignGrant'),
  },
};
