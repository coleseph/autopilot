import { R1 } from './helpers';
import type { RouteFixture } from './authz-matrix';

/** A fixture per non-public route. The matrix test fails when a new route has none. */
const P = { profileId: R1 };
const OVERRIDE = { profileId: R1, intentKey: 'salary_expectation' };
export const fixtures: Record<string, RouteFixture> = {
  'preferences.get': { params: P },
  'preferences.put': { params: P, body: { compFloor: 100000 } },
  'voice.get': {},
  'voice.putBannedPhrases': { body: { phrases: ['synergy'] } },
  'voice.putSamples': { body: { samples: ['x'.repeat(60)] } },
  'voice.deleteSamples': {},
  'profiles.list': {},
  'profiles.create': { body: { name: 'Backend' } },
  'profiles.get': { params: P },
  'profiles.update': { params: P, body: { name: 'Renamed' } },
  'profiles.duplicate': { params: P },
  'profiles.archive': { params: P },
  'profiles.makeDefault': { params: P },
  'profiles.putTitles': { params: P, body: { titles: [] } },
  'profiles.putOverride': { params: OVERRIDE, body: { value: '150000' } },
  'profiles.deleteOverride': { params: OVERRIDE },
  'profiles.resolved': { params: P },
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
