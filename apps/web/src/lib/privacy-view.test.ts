import { describe, expect, it } from 'vitest';
import {
  DATA_FAILURE_TEXT,
  DELETE_CONFIRM_WORD,
  asDataStepUp,
  canDownload,
  canRequestExport,
  deletionSentence,
  exportDownloadHosts,
  exportHostBootProblem,
  isDataNotice,
  isDeleteConfirmed,
  isExportDownloadUrl,
  isScheduled,
} from './privacy-view.js';

const exp = (status: 'queued' | 'running' | 'ready' | 'failed' | 'expired') => ({
  exportId: '0190f000-0000-7000-8000-0000000000d1',
  status,
  requestedAt: '2026-12-19T00:00:00.000Z',
  expiresAt: status === 'ready' ? '2026-12-22T00:00:00.000Z' : null,
});
const del = (status: 'none' | 'scheduled' | 'running' | 'completed' | 'failed' | 'cancelled') => ({
  status,
  requestedAt: status === 'none' ? null : '2026-12-19T00:00:00.000Z',
  scheduledFor: status === 'scheduled' ? '2026-12-26T00:00:00.000Z' : null,
});

describe('data view', () => {
  it('lets a new export be requested unless one is queued or running', () => {
    expect(canRequestExport(null)).toBe(true);
    expect(canRequestExport(exp('ready'))).toBe(true);
    expect(canRequestExport(exp('failed'))).toBe(true);
    expect(canRequestExport(exp('queued'))).toBe(false);
    expect(canRequestExport(exp('running'))).toBe(false);
  });

  it('offers a download only for a ready export', () => {
    expect(canDownload(exp('ready'))).toBe(true);
    expect(canDownload(exp('expired'))).toBe(false);
    expect(canDownload(null)).toBe(false);
  });

  it('shows the scheduled date and a cancel only while scheduled (AC 3)', () => {
    expect(isScheduled(del('scheduled'))).toBe(true);
    expect(isScheduled(del('running'))).toBe(false);
    expect(deletionSentence(del('scheduled'))).toContain('Sat, 26 Dec 2026');
    expect(deletionSentence(del('scheduled'))).toContain('cancel');
    expect(deletionSentence(del('running'))).toContain('can no longer be cancelled');
  });

  it('has a sentence for every deletion state', () => {
    for (const s of ['none', 'scheduled', 'running', 'completed', 'failed', 'cancelled'] as const)
      expect(deletionSentence(del(s)).length).toBeGreaterThan(10);
  });

  it('needs the exact word to confirm deletion', () => {
    expect(DELETE_CONFIRM_WORD).toBe('DELETE');
    expect(isDeleteConfirmed(' DELETE ')).toBe(true);
    expect(isDeleteConfirmed('delete')).toBe(false);
    expect(isDeleteConfirmed('')).toBe(false);
  });

  it('follows only https download links and only known step-up actions and notices', () => {
    expect(isExportDownloadUrl('https://bucket.s3.amazonaws.com/x?sig=1')).toBe(true);
    expect(isExportDownloadUrl('https://bucket.s3.us-east-1.amazonaws.com/x')).toBe(true);
    expect(isExportDownloadUrl('http://bucket.s3.amazonaws.com/x')).toBe(false);
    expect(isExportDownloadUrl('javascript:alert(1)')).toBe(false);
    expect(isExportDownloadUrl('https://evil.example.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://s3.amazonaws.com.evil.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://u:p@bucket.s3.amazonaws.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://other.example.com/x', 'exports.example.com')).toBe(false);
    expect(isExportDownloadUrl('https://exports.example.com/x', 'exports.example.com')).toBe(true);
    expect(asDataStepUp('delete')).toBe('delete');
    expect(asDataStepUp('drop')).toBeUndefined();
    expect(isDataNotice('export_requested')).toBe(true);
    expect(isDataNotice('toString')).toBe(false);
    expect(Object.keys(DATA_FAILURE_TEXT)).toHaveLength(7);
  });
});

describe('T-510: test for ASVS V3.7.2 export download host is required outside test and local', () => {
  it('pins the configured host in every environment', () => {
    for (const env of ['dev', 'staging', 'prod', 'test', 'local', undefined])
      expect(
        exportDownloadHosts({ AUTOPILOT_ENV: env, EXPORTS_DOWNLOAD_HOST: 'files.example.test' }),
      ).toEqual({ kind: 'pinned', host: 'files.example.test' });
  });

  it('allows the S3 wildcard only in test and local', () => {
    expect(exportDownloadHosts({ AUTOPILOT_ENV: 'test' })).toEqual({ kind: 'any_s3' });
    expect(exportDownloadHosts({ AUTOPILOT_ENV: 'local' })).toEqual({ kind: 'any_s3' });
  });

  it.each(['dev', 'staging', 'prod', 'production', '', undefined])(
    'refuses every download link when the host is missing (AUTOPILOT_ENV=%s)',
    (env) => {
      expect(exportDownloadHosts({ AUTOPILOT_ENV: env })).toEqual({ kind: 'none' });
      expect(exportDownloadHosts({ AUTOPILOT_ENV: env, EXPORTS_DOWNLOAD_HOST: '' })).toEqual({
        kind: 'none',
      });
    },
  );

  it('fails boot in a deployed environment without the host, and not elsewhere', () => {
    for (const env of ['dev', 'staging', 'prod'])
      expect(exportHostBootProblem({ AUTOPILOT_ENV: env })).toMatch(/EXPORTS_DOWNLOAD_HOST/);
    for (const env of ['test', 'local', undefined])
      expect(exportHostBootProblem({ AUTOPILOT_ENV: env })).toBeNull();
    expect(
      exportHostBootProblem({ AUTOPILOT_ENV: 'prod', EXPORTS_DOWNLOAD_HOST: 'files.example.test' }),
    ).toBeNull();
  });
});
