/**
 * Production pipeline source (T-707): the Applications board and table, the application detail page
 * and the Today queues read `GET /v1/applications` and `GET /v1/applications/:id` with the visitor's
 * own cookies. Failures become `PipelineUnavailableError`, so the pages show their error state and
 * never invented data. The fixture source (instrumentation.ts) stays for browser tests only.
 */
import * as api from '@autopilot/app-client/applications';
import { call, type SupportApiDeps } from '../lib/support-api.js';
import { PipelineUnavailableError, type PipelineSource } from './source-types.js';
import { serverDeps } from '../lib/server-api.js';

export { categoryLabel, fromDetail, fromListItem } from '@autopilot/app-client/applications';

async function deps(): Promise<SupportApiDeps> {
  return await serverDeps();
}

export function createApiPipelineSource(): PipelineSource {
  return {
    async list() {
      const d = await deps();
      const res = await api.loadApplications((fn) => call(d, fn));
      if (!res.ok) throw new PipelineUnavailableError();
      return res.value;
    },
    async ready() {
      const d = await deps();
      const res = await api.loadReady((fn) => call(d, fn));
      if (!res.ok) throw new PipelineUnavailableError();
      return res.value;
    },
    async get(applicationId) {
      const d = await deps();
      const res = await api.loadApplication((fn) => call(d, fn), applicationId);
      if (res.ok) return res.value;
      if (res.reason === 'not_found') return null;
      throw new PipelineUnavailableError();
    },
    async markSent(applicationId) {
      const d = await deps();
      const res = await api.markSent((fn) => call(d, fn), applicationId);
      if (!res.ok) throw new PipelineUnavailableError();
      return res.value;
    },
    async undoMarkSent(applicationId) {
      const d = await deps();
      const res = await api.undoMarkSent((fn) => call(d, fn), applicationId);
      if (!res.ok) throw new PipelineUnavailableError();
      return res.value;
    },
    async receipt(applicationId) {
      const d = await deps();
      const res = await api.loadReceipt((fn) => call(d, fn), applicationId);
      return res.ok ? res.value : null;
    },
    async withdraw(applicationId) {
      const d = await deps();
      const res = await api.withdrawApplication((fn) => call(d, fn), applicationId);
      return res.ok ? res.value : null;
    },
  };
}
