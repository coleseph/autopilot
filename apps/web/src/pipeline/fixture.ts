/** In-memory pipeline source for browser tests: one application per state. Test-session flag only. */
import { APPLICATION_STATES, type ApplicationState } from '@autopilot/contracts';
import type { PipelineSource } from './source.js';
import type { PipelineApplication, Receipt } from './view.js';

const idOf = (i: number): string => `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function make(state: ApplicationState, i: number): PipelineApplication {
  const day = String(1 + (i % 28)).padStart(2, '0');
  return {
    id: idOf(i),
    title: i % 2 === 0 ? 'Backend Engineer' : 'Platform Engineer',
    company: `Example ${String.fromCharCode(65 + (i % 26))} Co`,
    profile: i % 3 === 0 ? 'Backend' : 'Platform',
    state,
    lane: i % 3 === 0 ? 'auto' : i % 3 === 1 ? 'one_tap' : 'manual',
    updatedAt: `2026-12-${day}T09:00:00.000Z`,
    strength: 50 + ((i * 7) % 50),
    strengthParts: [
      { label: 'Requirements covered', score: 60 + ((i * 3) % 40) },
      { label: 'Experience match', score: 55 + ((i * 5) % 45) },
      { label: 'Seniority fit', score: 70 },
    ],
    timeline: [
      {
        at: `2026-12-${day}T08:00:00.000Z`,
        label: 'Matched to your Backend profile',
        actor: 'system',
      },
      {
        at: `2026-12-${day}T09:00:00.000Z`,
        label: `Moved to ${state.replaceAll('_', ' ')}`,
        actor: 'system',
      },
    ],
    emails:
      state === 'acknowledged' || state === 'interview_requested'
        ? [
            {
              id: `e-${String(i)}`,
              kindLabel: 'Interview request',
              receivedAt: `2026-12-${day}T10:00:00.000Z`,
            },
          ]
        : [],
    postingUnderReview: false,
    repliesToInbox: state === 'submitted',
    hasReceipt: state === 'submitted',
  };
}

export const FIXTURE_PIPELINE: readonly PipelineApplication[] = APPLICATION_STATES.map((s, i) =>
  make(s, i + 1),
);

const receiptOf = (a: PipelineApplication): Receipt => ({
  orgName: a.company,
  jobTitle: a.title,
  sentAt: a.updatedAt,
  sentBy: 'you',
  sharedFields: ['Full name', 'Email', 'Why do you want to work here?', 'resume.pdf'],
  openedOn: ['2026-12-20', '2026-12-21'],
  withdrawnAt: null,
});

export function createFixturePipelineSource(): PipelineSource {
  const withdrawn = new Map<string, string>();
  const find = (id: string): PipelineApplication | null => {
    const app = FIXTURE_PIPELINE.find((a) => a.id === id) ?? null;
    return app !== null && withdrawn.has(id) ? { ...app, state: 'withdrawn' } : app;
  };
  return {
    list: () => Promise.resolve([...FIXTURE_PIPELINE]),
    ready: () =>
      Promise.resolve(
        FIXTURE_PIPELINE.filter((a) => a.state === 'approved').map((a) => ({
          id: a.id,
          title: a.title,
          company: a.company,
          approvedAt: a.updatedAt,
        })),
      ),
    markSent: () => Promise.resolve({ ok: true }),
    undoMarkSent: () => Promise.resolve({ ok: true }),
    get: (id) => Promise.resolve(find(id)),
    receipt: (id) => {
      const app = find(id);
      if (app?.hasReceipt !== true) return Promise.resolve(null);
      return Promise.resolve({ ...receiptOf(app), withdrawnAt: withdrawn.get(id) ?? null });
    },
    withdraw: (id) => {
      withdrawn.set(id, '2026-12-31T11:00:00.000Z');
      return Promise.resolve({ ok: true });
    },
  };
}
