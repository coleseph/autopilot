import { routeTable } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { missingFixtures, runMatrix } from './authz-matrix';
import { demoFixtures, fixtures } from './fixtures';
import { demoTable, testApp } from './helpers';

describe('authorization matrix', () => {
  it('every route x {owner, other, anonymous, extension} (real route table)', async () => {
    const app = await testApp({}, {});
    expect(missingFixtures(routeTable, fixtures)).toEqual([]);
    expect(await runMatrix(app, routeTable, fixtures)).toEqual([]);
  });

  it('matrix logic holds for every policy kind (demo routes)', async () => {
    const app = await testApp();
    expect(await runMatrix(app, demoTable, demoFixtures)).toEqual([]);
  });

  it('fails when a non-public route has no fixture', () => {
    expect(missingFixtures(demoTable, {})).toEqual(['widgets.me', 'widgets.get', 'widgets.create']);
  });
});
