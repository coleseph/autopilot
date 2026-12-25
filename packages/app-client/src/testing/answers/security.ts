// Fake answers for the Security routes (T-931). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/auth\/sessions$/u,
    {
      items: [
        {
          id: 's1',
          current: true,
          createdAt: '2026-12-19T00:00:00.000Z',
          lastActiveAt: '2026-12-19T01:00:00.000Z',
          authMethod: 'passkey',
          device: 'Chrome on macOS',
          ipPrefix: '203.0.113.0/24',
        },
      ],
    },
  ],
  [
    /^GET \/v1\/auth\/devices$/u,
    {
      items: [
        {
          pairingId: ID,
          kind: 'phone',
          platform: 'ios',
          deviceLabel: 'My phone',
          pairedAt: '2026-12-19T00:00:00.000Z',
          lastRefreshAt: '2026-12-19T01:00:00.000Z',
        },
      ],
    },
  ],
  [
    /^GET \/v1\/auth\/me$/u,
    { userId: ID, audience: 'mobile', stepUpFresh: false, linkPending: false },
  ],
  [/^DELETE \/v1\/auth\/sessions\/[^/]+$/u, { ok: true }],
  [/^POST \/v1\/auth\/sessions\/revoke-others$/u, { revoked: 2 }],
  [/^DELETE \/v1\/auth\/devices\/[^/]+$/u, { ok: true }],
];
