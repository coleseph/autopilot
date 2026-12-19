import { describe, expect, it } from 'vitest';
import type { WorkflowDefinition } from '../workflows/define.js';
import { privacyExportHandlers } from './index.js';

const U = '0190f000-0000-7000-8000-000000000001';
const E = '0190f000-0000-7000-8000-0000000000e1';
const N = '0190f000-0000-7000-8000-0000000000a1';

function recorder<I>(name: string) {
  const started: { input: I; workflowId: string }[] = [];
  const wf: WorkflowDefinition<I> = {
    name,
    start: (input, { workflowId }) => {
      started.push({ input, workflowId });
      return Promise.resolve(workflowId);
    },
    run: () => Promise.reject(new Error('unused')),
  };
  return { wf, started };
}

describe('privacy export outbox handlers (T-210 wiring)', () => {
  it('starts each workflow with the outbox key as its id and only the schema fields', async () => {
    const ex = recorder<{ userId: string; exportId: string }>('privacy.export');
    const dl = recorder<{ userId: string; exportId: string; nonce: string; deleteAfterMs: number }>(
      'privacy.export_download_cleanup',
    );
    const h = privacyExportHandlers({ export: ex.wf, downloadCleanup: dl.wf });
    expect(Object.keys(h).sort()).toEqual(['workflow.export', 'workflow.export_download_cleanup']);

    await h['workflow.export']?.({
      topic: 'workflow.export',
      idempotencyKey: `export:${E}`,
      payload: { userId: U, exportId: E, trace: undefined },
    } as never);
    await h['workflow.export_download_cleanup']?.({
      topic: 'workflow.export_download_cleanup',
      idempotencyKey: `export-dl:${E}:${N}`,
      payload: { userId: U, exportId: E, nonce: N, deleteAfterMs: 1_800_000_000_000 },
    } as never);

    expect(ex.started).toEqual([{ input: { userId: U, exportId: E }, workflowId: `export:${E}` }]);
    expect(dl.started).toEqual([
      {
        input: { userId: U, exportId: E, nonce: N, deleteAfterMs: 1_800_000_000_000 },
        workflowId: `export-dl:${E}:${N}`,
      },
    ]);
  });
});
