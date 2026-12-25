/**
 * Builds the `expo export --platform web` bundle the screenshots photograph (T-908 L3). The API
 * origin is baked in at build time, so the fake API starts first and its loopback origin is passed
 * in. The output is for tests only and never shipped.
 */
import { spawn } from 'node:child_process';

export function exportWeb(appDir: string, outDir: string, apiOrigin: string): Promise<void> {
  return new Promise((resolveExport, reject) => {
    const child = spawn(
      'pnpm',
      ['exec', 'expo', 'export', '--clear', '--platform', 'web', '--output-dir', outDir],
      {
        cwd: appDir,
        env: {
          ...process.env,
          APP_VARIANT: 'dev',
          API_ORIGIN: apiOrigin,
          EXPO_PUBLIC_FAKE_API: '1',
          EXPO_OFFLINE: '1',
          EXPO_NO_TELEMETRY: '1',
          CI: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let tail = '';
    const keep = (chunk: Buffer): void => {
      tail = (tail + chunk.toString()).slice(-4000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolveExport();
      else reject(new Error(`expo export failed (${String(code)}):\n${tail}`));
    });
  });
}
