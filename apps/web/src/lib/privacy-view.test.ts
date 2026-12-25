import { describe, expect, it } from 'vitest';
import {
  DATA_FAILURE_TEXT,
  asDataStepUp,
  exportDownloadHosts,
  exportHostBootProblem,
  isDataNotice,
  isExportDownloadUrl,
} from './privacy-view.js';

describe('data view', () => {
  it('follows only https download links and only known step-up actions and notices', () => {
    expect(isExportDownloadUrl('https://bucket.s3.amazonaws.com/x?sig=1')).toBe(true);
    expect(isExportDownloadUrl('http://bucket.s3.amazonaws.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://evil.example.com/x')).toBe(false);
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
