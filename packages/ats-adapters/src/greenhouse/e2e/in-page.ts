/**
 * Test-only bundle injected into fixture pages: the extension's path (DOM driver, executed in
 * the page) for the same FillPlan the Playwright driver runs (T-405 AC3). Built by esbuild in
 * the e2e test; never shipped.
 */
import { createDomDriver, type FillPlan } from '@autopilot/ats-core';
import { greenhouse } from '../index.js';

interface InPageFile {
  readonly fileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly base64: string;
}

declare global {
  interface Window {
    __autopilotFill?: (plan: FillPlan, files: InPageFile[]) => Promise<unknown>;
  }
}

window.__autopilotFill = async (plan, files) => {
  const driver = createDomDriver(document);
  const result = await greenhouse.fill(driver, plan, {
    traceId: 'e2e-dom',
    loadFile: (h) => {
      const f = files.find((x) => x.fileId === h.fileId);
      if (!f) return Promise.reject(new Error('file not provided'));
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return Promise.resolve({ name: f.name, mimeType: f.mimeType, bytes });
    },
  });
  return JSON.parse(JSON.stringify(result)) as unknown;
};
