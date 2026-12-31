/** T-805 AC 2: the trace step names what is missing, and passes only when every store has the id. */
import { describe, expect, it } from 'vitest';
import { findByTrace, traceGaps, type TraceDb } from './trace.js';

const IDS = { accept: 'a'.repeat(32), approve: 'b'.repeat(32) };

function db(over: Partial<TraceDb> = {}): TraceDb {
  return {
    events: (t) => Promise.resolve(t === IDS.approve ? ['approve'] : []),
    audit: (t) => Promise.resolve(t === IDS.approve ? ['application.approve'] : []),
    outbox: (t) =>
      Promise.resolve(
        t === IDS.accept
          ? [
              { topic: 'workflow.draft', key: 'k1' },
              { topic: 'workflow.prepare_answers', key: 'k3' },
            ]
          : [{ topic: 'application.approved', key: 'k2' }],
      ),
    workflows: (keys) => Promise.resolve(keys),
    steps: (keys) => Promise.resolve(keys),
    llmCalls: (t) => Promise.resolve(t === IDS.accept ? 2 : 0),
    ...over,
  };
}

describe('trace step (T-805 AC 2)', () => {
  it('finds nothing missing when every store holds the trace ids', async () => {
    const found = await findByTrace(db(), IDS);
    expect(found.workflows).toEqual(['k2', 'k1', 'k3']);
    expect(traceGaps(found)).toEqual([]);
  });

  it('T-956: an accept needs no preparation row of its own, the draft workflow prepares', async () => {
    const outbox = (t: string) =>
      Promise.resolve(
        t === IDS.accept
          ? [{ topic: 'workflow.draft', key: 'k1' }]
          : [{ topic: 'application.approved', key: 'k2' }],
      );
    expect(traceGaps(await findByTrace(db({ outbox }), IDS))).toEqual([]);
  });

  it.each([
    ['events', { events: () => Promise.resolve([]) }, 'application_events'],
    ['audit', { audit: () => Promise.resolve(['other']) }, 'audit_events'],
    [
      'accept outbox with an unrelated row',
      {
        outbox: (t: string) =>
          Promise.resolve(
            t === IDS.accept
              ? [
                  { topic: 'x', key: 'k1' },
                  { topic: 'workflow.prepare_answers', key: 'k3' },
                ]
              : [{ topic: 'application.approved', key: 'k2' }],
          ),
      },
      'workflow.draft',
    ],
    [
      'approve outbox',
      {
        outbox: (t: string) =>
          Promise.resolve(
            t === IDS.accept
              ? [
                  { topic: 'workflow.draft', key: 'k1' },
                  { topic: 'workflow.prepare_answers', key: 'k3' },
                ]
              : [],
          ),
      },
      'application.approved',
    ],
    [
      'draft workflow',
      { workflows: (k: readonly string[]) => Promise.resolve(k.filter((x) => x !== 'k1')) },
      'dbos.workflow_status',
    ],
    [
      'draft step',
      { steps: (k: readonly string[]) => Promise.resolve(k.filter((x) => x !== 'k1')) },
      'workflow step',
    ],
    ['llm calls', { llmCalls: () => Promise.resolve(0) }, 'llm_calls'],
  ] as const)('names the gap when %s has no row', async (_name, over, mention) => {
    const gaps = traceGaps(await findByTrace(db(over), IDS));
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain(mention);
  });
});
