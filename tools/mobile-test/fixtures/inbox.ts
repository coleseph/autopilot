/** Inbox scenarios (T-926): connected with activity, and not connected (the disclosure). */
import { defineScenario } from '../fake-api/types.js';
import { FIXED_NOW, seeded } from './build.js';

const DAY = 24 * 60;
const iso = (minutesFromNow: number) => new Date(FIXED_NOW + minutesFromNow * 60_000).toISOString();

const CONNECTED = {
  offered: true,
  connected: true,
  status: 'active' as const,
  mode: 'dry_run' as const,
  connectedAt: iso(-3 * DAY),
  lastSyncAt: iso(-30),
};

export const inboxConnected = defineScenario({
  name: 'inbox.connected',
  state: () => {
    const s = seeded(6);
    const row = (category: string, actionTaken: string, ago: number, extra = {}) => ({
      id: s.id(),
      senderDomain: 'acme.example',
      category,
      confidence: 0.9,
      method: 'rules' as const,
      actionTaken,
      dryRun: false,
      receivedAt: s.iso(ago),
      createdAt: s.iso(ago),
      undoneAt: null,
      undoExpiresAt: iso(20 * DAY),
      ...extra,
    });
    return {
      items: [
        row('rejection', 'archive', 60),
        row('interview', 'label', 180),
        row('rejection', 'archive', 600, { undoneAt: s.iso(500) }),
      ],
    };
  },
  handlers: {
    'inbox.gmail_status': CONNECTED,
    'inbox.gmail_activity': (_req, state) => ({ items: state.items }),
  },
});

export const inboxNotConnected = defineScenario({
  name: 'inbox.not_connected',
  state: () => ({}),
  handlers: {
    'inbox.gmail_status': {
      offered: true,
      connected: false,
      status: 'not_connected',
      mode: null,
      connectedAt: null,
      lastSyncAt: null,
    },
  },
});

export const INBOX_SCENARIOS = [inboxConnected, inboxNotConnected] as const;
