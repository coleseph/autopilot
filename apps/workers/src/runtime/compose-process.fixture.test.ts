/**
 * T-728 part 1c: on the fixture network a dev general worker schedules discovery (D6), the
 * schedule scale reaches the wiring (D7), and the dev object directory and local extractor are
 * wired (D4/D5). Own file: DBOS registers each workflow name once per process.
 */
import { LocalKms } from '@autopilot/crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { restrictWorkflowRegistration } from '../workflows/define.js';
import { workflowAllowed } from '../workflows/roles.js';
import { devEnv } from './__fixtures__/env.js';
import { workerScheduledJobs } from './compose.js';
import { composeWorker } from './compose-process.js';
import { loadWorkerConfig } from './config.js';
import { roleJobs } from './start.js';

const noS3 = { send: () => Promise.reject(new Error('no network in unit tests')) };

describe('fixture network composition (T-728)', () => {
  it('wires discovery, the dev object directory, local extraction and the schedule scale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fixture-compose-'));
    const env = {
      ...devEnv('general'),
      FIXTURE_NETWORK_ORIGIN: 'http://127.0.0.1:4100',
      DEV_OBJECT_DIR: dir,
      RESUME_EXTRACT_LOCAL: '1',
      SCHEDULE_SCALE: '600',
    };
    const composed = composeWorker(loadWorkerConfig(env), { s3: noS3, kms: new LocalKms() });
    restrictWorkflowRegistration((name) => workflowAllowed('general', name));
    try {
      const wiring = composed.build('general');
      const jobs = Object.keys(roleJobs('general', workerScheduledJobs(wiring)));
      expect(jobs).toContain('discovery.registry_health');
      expect(composed.disabled).not.toContain('discovery.registry_health');
      expect(composed.disabled).not.toContain('workflow.resume_import');
      expect(composed.disabled).not.toContain('files.scan');
      expect(composed.fallbacks).toEqual(
        expect.arrayContaining([
          'fixture-network',
          'fixture-discovery',
          'dev-object-dir',
          'local-resume-extractor',
          'schedule-scale',
        ]),
      );
      expect(wiring.scheduleScale).toBe(600);
      expect(wiring.workflows?.filesScan).toBeDefined();
    } finally {
      restrictWorkflowRegistration(null);
      await composed.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
