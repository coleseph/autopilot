/**
 * Upload-scan instruments (T-718 section 5, T-716). Attributes are enums only: no file id, name,
 * user or signature name ever reaches a metric.
 */
import { defineCounter, defineGauge } from '@autopilot/observability';

export const SCAN_OUTCOMES = [
  'clean',
  'infected',
  'rejected',
  'stale',
  'gave_up',
  'error',
] as const;

export const fileScans = defineCounter({
  name: 'files.scans',
  description: 'Upload scans by outcome; error is a scanner or object-store failure',
  unit: '1',
  attributes: ['outcome'],
  outcomes: SCAN_OUTCOMES,
  // `outcome` is the only attribute, so the scan-failures alarm reads the instrument's own set.
});

/** Reported for 3 minutes: the monitor polls each minute, so a stopped monitor shows as no data. */
export const SCANNER_SIGNATURE_TTL_MS = 180_000;

export const scannerSignatureAge = defineGauge({
  name: 'scanner.signature_age_seconds',
  description: 'Age of the scanner signature database, from clamd VERSION',
  unit: 's',
  attributes: [],
  ttlMs: SCANNER_SIGNATURE_TTL_MS,
});
