// Fake answers for the Inbox routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const STATUS = {
  offered: true,
  connected: true,
  status: 'active',
  mode: 'dry_run',
  connectedAt: '2026-12-19T00:00:00.000Z',
  lastSyncAt: '2026-12-19T01:00:00.000Z',
};
const ITEM = {
  id: ID,
  senderDomain: 'acme.com',
  category: 'rejection',
  confidence: 0.9,
  method: 'rules',
  actionTaken: 'archive',
  dryRun: false,
  receivedAt: '2026-12-19T00:00:00.000Z',
  createdAt: '2026-12-19T00:00:00.000Z',
  undoneAt: null,
  undoExpiresAt: '2027-01-18T00:00:00.000Z',
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/inbox\/gmail$/u, STATUS],
  [/^GET \/v1\/inbox\/gmail\/activity$/u, { items: [ITEM] }],
  [/^PUT \/v1\/inbox\/gmail\/mode$/u, { ...STATUS, mode: 'active' }],
  [/^POST \/v1\/inbox\/gmail\/activity\/[^/]+\/undo$/u, { queued: true, application: 'reverted' }],
  [/^DELETE \/v1\/inbox\/gmail$/u, { disconnecting: true }],
];
