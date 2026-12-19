// Fails when any `uses:` under .github/ is not pinned to a 40-char commit SHA (T-003 AC 4).
// Local actions (`./...`) are exempt; docker:// refs must carry a sha256 digest.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Violation {
  file: string;
  line: number;
  ref: string;
}

const USES = /^\s*-?\s*uses:\s*['"]?([^\s'"#]+)/;

export function checkWorkflowText(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  text.split('\n').forEach((raw, i) => {
    const m = USES.exec(raw);
    const ref = m?.[1];
    if (ref === undefined || ref.startsWith('./') || !ref.includes('/')) return; // CodeQL query-suite names are not actions
    const ok = ref.startsWith('docker://')
      ? /@sha256:[0-9a-f]{64}$/.test(ref)
      : /@[0-9a-f]{40}$/.test(ref);
    if (!ok) out.push({ file, line: i + 1, ref });
  });
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export function checkDir(dir: string): Violation[] {
  return walk(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => checkWorkflowText(f, readFileSync(f, 'utf8')));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? '.github';
  const v = checkDir(dir);
  for (const x of v) console.error(`${x.file}:${String(x.line)}: unpinned action ${x.ref}`);
  if (v.length > 0) process.exit(1);
  console.log('all actions pinned by commit SHA');
}
