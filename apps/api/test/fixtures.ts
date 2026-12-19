import { R1 } from './helpers';
import type { RouteFixture } from './authz-matrix';

/** A fixture per non-public route. The matrix test fails when a new route has none. */
export const fixtures: Record<string, RouteFixture> = {};

export const demoFixtures: Record<string, RouteFixture> = {
  'widgets.me': {},
  'widgets.get': { params: { widgetId: R1 } },
  'widgets.create': { body: { name: 'n' } },
};
