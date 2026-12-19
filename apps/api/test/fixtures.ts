import { R1 } from './helpers';
import type { RouteFixture } from './authz-matrix';

/** A fixture per non-public route. The matrix test fails when a new route has none. */
export const fixtures: Record<string, RouteFixture> = {
  'files.createUpload': {
    body: {
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    },
  },
  'files.complete': { params: { id: R1 } },
  'files.download': { params: { id: R1 } },
};

export const demoFixtures: Record<string, RouteFixture> = {
  'widgets.me': {},
  'widgets.get': { params: { widgetId: R1 } },
  'widgets.create': { body: { name: 'n' } },
};
