/** T-932: which export download links a build may fetch (ASVS V3.7.2, web's rule). */
import { exportDownloadAllowed, readRuntimeConfig } from './runtime';

jest.mock('expo-constants', () => ({ expoConfig: { extra: {} } }));

const S3 = 'https://autopilot-exports.s3.us-east-1.amazonaws.com/a.zip?X-Amz-Signature=x';
const PINNED = 'https://exports.autopilot.example/a.zip';

const cfg = (variant: string, exportsDownloadHost?: string) =>
  readRuntimeConfig({
    variant,
    apiOrigin: variant === 'dev' ? 'http://localhost:4000' : 'https://api.autopilot.example',
    webOrigin: variant === 'dev' ? 'http://localhost:3000' : 'https://app.autopilot.example',
    ...(exportsDownloadHost === undefined ? {} : { exportsDownloadHost }),
  });

describe('T-932 export download host', () => {
  it('a pinned host allows that host only', () => {
    const c = cfg('prod', 'exports.autopilot.example');
    expect(exportDownloadAllowed(PINNED, c)).toBe(true);
    expect(exportDownloadAllowed(S3, c)).toBe(false);
  });

  it('staging and prod without a pinned host refuse every link', () => {
    for (const v of ['staging', 'prod']) {
      expect(exportDownloadAllowed(S3, cfg(v))).toBe(false);
      expect(exportDownloadAllowed(PINNED, cfg(v))).toBe(false);
    }
  });

  it('dev allows only the S3 pattern, and never plain http or credentials in the link', () => {
    const c = cfg('dev');
    expect(exportDownloadAllowed(S3, c)).toBe(true);
    expect(exportDownloadAllowed(PINNED, c)).toBe(false);
    expect(exportDownloadAllowed(S3.replace('https:', 'http:'), c)).toBe(false);
    expect(exportDownloadAllowed(S3.replace('https://', 'https://u:p@'), c)).toBe(false);
  });
});
