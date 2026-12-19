/**
 * Runs the bundled sandbox in a locked child process (docs/design/T-203.md section 4.2): empty
 * environment (no AWS or database credentials), an empty temporary working directory, Node's
 * permission model with read access to the bundle only (no file writes, child processes,
 * workers, addons or WASI), a heap cap, a wall-clock kill and an output cap.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXTRACT_LIMITS, ExtractResult, type FileKind } from './result.js';

const MAX_STDOUT = 2 * 1024 * 1024;

export interface RunOptions {
  /** Path of the bundle built by buildSandbox. */
  bundle: string;
  timeoutMs?: number;
}

/** Raw run: returns stdout, or a timeout/crash marker. Exposed for the sandbox tests. */
export function runSandboxRaw(
  bundle: string,
  input: Buffer,
  timeoutMs: number = EXTRACT_LIMITS.wallClockMs,
): Promise<{ stdout: string; timedOut: boolean; code: number | null }> {
  const cwd = mkdtempSync(join(tmpdir(), 'resume-sandbox-'));
  const child = spawn(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${dirname(bundle)}`,
      `--max-old-space-size=${String(EXTRACT_LIMITS.heapMb)}`,
      '--disallow-code-generation-from-strings',
      bundle,
    ],
    { cwd, env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  return new Promise((resolve) => {
    let stdout = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
      if (stdout.length > MAX_STDOUT) child.kill('SIGKILL');
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.on('close', (code) => {
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
      resolve({ stdout, timedOut, code });
    });
  });
}

/** Extracts text from `bytes` in the local sandbox. Never throws; failures are error codes. */
export async function runLocalSandbox(
  bytes: Buffer,
  kind: FileKind,
  opts: RunOptions,
): Promise<ExtractResult> {
  const input = Buffer.concat([Buffer.from([kind === 'docx' ? 1 : 0]), bytes]);
  const { stdout, timedOut } = await runSandboxRaw(opts.bundle, input, opts.timeoutMs);
  if (timedOut) return { ok: false, error: 'extraction_timeout' };
  try {
    return ExtractResult.parse(JSON.parse(stdout));
  } catch {
    return { ok: false, error: 'extraction_failed' };
  }
}
