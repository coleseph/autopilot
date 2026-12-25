/**
 * Lint for the Maestro flows (T-908 section 7). Flows are simple YAML, and the rules are about
 * flakes and brittleness, so a small block scanner is enough:
 *
 * - no `retry:` anywhere (retries are zero everywhere; a flake is fixed, never retried into green);
 * - `extendedWaitUntil` waits for an element by `id` (a testID), never by text or a bare timeout;
 * - `waitForAnimationToEnd` has no fixed timeout over 2 s;
 * - elements are found by `id`, never by text (a string argument or a `text:` key).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FlowIssue {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}

const COMMAND = /^(\s*)-\s+([A-Za-z]+)\s*:(.*)$/;
const TEXT_COMMANDS = new Set(['tapOn', 'assertVisible', 'assertNotVisible', 'longPressOn']);

function blockOf(lines: readonly string[], start: number, indent: number): string[] {
  const block: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const lead = line.length - line.trimStart().length;
    if (lead <= indent) break;
    block.push(line);
  }
  return block;
}

export function lintFlow(file: string, source: string): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const lines = source.split('\n');
  const add = (i: number, rule: string, message: string): void => {
    issues.push({ file, line: i + 1, rule, message });
  };
  lines.forEach((line, i) => {
    if (/^\s*-?\s*retry\s*:/.test(line)) add(i, 'no-retry', 'retries are zero; fix the flake');
    const m = COMMAND.exec(line);
    if (!m) return;
    const [, lead = '', command = '', rest = ''] = m;
    const inline = rest.trim();
    const block = blockOf(lines, i, lead.length).join('\n');
    if (command === 'extendedWaitUntil' && !/\bid\s*:/.test(block))
      add(i, 'wait-for-id', 'extendedWaitUntil must wait for an element by id (a testID)');
    if (command === 'waitForAnimationToEnd') {
      const t = /timeout\s*:\s*(\d+)/.exec(`${inline}\n${block}`);
      if (t && Number(t[1]) > 2000)
        add(i, 'short-animation-wait', 'waitForAnimationToEnd timeout over 2000 ms');
    }
    if (TEXT_COMMANDS.has(command)) {
      if (inline !== '' && !inline.startsWith('{') && !inline.startsWith('#'))
        add(i, 'by-id', `${command} with a text argument; find the element by id`);
      if (/^\s*text\s*:/m.test(block))
        add(i, 'by-id', `${command} by text; find the element by id`);
    }
  });
  return issues;
}

export function lintFlowDir(dir: string): FlowIssue[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .flatMap((f) => lintFlow(f, readFileSync(join(dir, f), 'utf8')));
}

if (process.argv[1]?.endsWith('lint-flows.ts')) {
  const dir = process.argv[2] ?? 'apps/mobile/e2e/flows';
  const found = lintFlowDir(dir);
  for (const i of found) process.stderr.write(`${i.file}:${i.line} [${i.rule}] ${i.message}\n`);
  if (found.length > 0) process.exitCode = 1;
  else process.stdout.write(`flows: ${dir} is clean\n`);
}
