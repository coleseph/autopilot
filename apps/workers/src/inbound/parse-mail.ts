/**
 * Reads one message in a child process of its own (T-1013 section 3.3): empty environment, so no
 * credential of any kind; Node's permission model with read access to the parser's one file; a
 * memory limit; 20 seconds; a limit on what comes back, and a schema for it. The permission model
 * does not cover sockets, so the child (parse-child.ts) takes every network call away from itself
 * before the parser is loaded. That holds inside the process; the task itself can reach port 443.
 */
import { spawn } from 'node:child_process';
import type { RawMail } from '@autopilot/inbox/raw-mail';
import { z } from 'zod';

const PARSE_LIMITS = {
  wallClockMs: 20_000,
  heapMb: 192,
  /** 200,000 characters of text and as many of a calendar, six bytes each at worst in JSON. */
  outputBytes: 4 * 1024 * 1024,
} as const;

const Read = z.strictObject({
  from: z.strictObject({ name: z.string().max(1_000), address: z.string().max(1_000) }).nullable(),
  subject: z.string().max(10_000),
  messageId: z.string().max(1_000).nullable(),
  text: z.string().max(200_000),
  calendar: z.string().max(200_000).nullable(),
  cut: z.boolean(),
}) satisfies z.ZodType<RawMail>;

/** The child could not even start: ours to repair, so the queue brings the message again. */
export class ParserUnavailableError extends Error {
  constructor() {
    super('the mail parser did not start');
    this.name = 'ParserUnavailableError';
  }
}

function runChild(script: string, bytes: Uint8Array, timeoutMs: number): Promise<string | null> {
  const child = spawn(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${script}`,
      `--max-old-space-size=${String(PARSE_LIMITS.heapMb)}`,
      '--disallow-code-generation-from-strings',
      script,
    ],
    { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  return new Promise((resolve, reject) => {
    const out: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      size += d.length;
      if (size > PARSE_LIMITS.outputBytes) child.kill('SIGKILL');
      else out.push(d);
    });
    // A child that dies early closes its end; the exit code says enough.
    child.stdin.on('error', () => undefined);
    child.stdin.end(bytes);
    child.on('error', () => {
      clearTimeout(timer);
      reject(new ParserUnavailableError());
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(out).toString('utf8') : null);
    });
  });
}

/** `script` is the bundled child (tools/build/bundle-app.ts). Null: the message broke or outlasted it. */
export function createMailParser(script: string, timeoutMs: number = PARSE_LIMITS.wallClockMs) {
  return async (bytes: Uint8Array): Promise<RawMail | null> => {
    const out = await runChild(script, bytes, timeoutMs);
    if (out === null) return null;
    try {
      return Read.parse(JSON.parse(out));
    } catch {
      return null;
    }
  };
}
