/**
 * The rule-table row for the systems where the person sends (T-754 D2), kept here so the table test
 * stays under the file-length limit. A ready adapter changes nothing on such a system.
 */
import type { LanePolicyInputV2 } from '@autopilot/contracts';
import { PERSON_SENDS_MESSAGE } from '../lane.js';
import type { ClickCategory, PlacementOutcome, PlacementReasonCode } from '../placement.js';

export const PERSON_SENDS_ROW: [
  string,
  Partial<LanePolicyInputV2>,
  PlacementOutcome,
  PlacementReasonCode,
  ClickCategory | null,
  string,
] = [
  'person-sends system',
  { ats: { kind: 'workable', adapterReady: true } },
  'manual',
  'person_sends',
  null,
  PERSON_SENDS_MESSAGE,
];
