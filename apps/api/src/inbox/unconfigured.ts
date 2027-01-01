/**
 * The Gmail service when the Gmail variable group is unset (T-701): status reads "not connected",
 * connecting answers 503 `unavailable`, and push deliveries are refused as unauthenticated.
 */
import { AppError } from '@autopilot/contracts';
import type { GmailConnectService } from '@autopilot/inbox';

const unavailable = () => Promise.reject(new AppError('unavailable', 'Gmail is not configured'));

export const unconfiguredGmail: GmailConnectService = {
  status: () =>
    Promise.resolve({
      offered: false,
      connected: false,
      status: 'not_connected',
      mode: null,
      connectedAt: null,
      lastSyncAt: null,
    }),
  startConnect: unavailable,
  completeConnect: unavailable,
  startMobileConnect: unavailable,
  beginFlow: unavailable,
  stashCallback: unavailable,
  completeMobileConnect: unavailable,
  cancelMobileConnect: unavailable,
  setMode: unavailable,
  activity: () => Promise.resolve([]),
  requestUndo: unavailable,
  disconnect: () => Promise.resolve(),
  handlePush: () => Promise.reject(new AppError('unauthenticated', 'Authentication required')),
};
