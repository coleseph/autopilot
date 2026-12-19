/**
 * Derives fixtures/evals/classifyEmail/golden.jsonl from the labelled set (T-502): the messages the
 * rules leave to the model, in exactly the minimized form the model route receives, with the
 * label as the expected category. Deterministic; `--check` fails if the committed file differs.
 *
 * Usage: pnpm --filter @autopilot/inbox exec tsx src/classifier/derive-golden.ts [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classifyMessage, type ModelInput } from './classify.js';
import { loadLabelled, toMessage } from './labelled.js';

const OUT = fileURLToPath(
  new URL('../../../../fixtures/evals/classifyEmail/golden.jsonl', import.meta.url),
);

export async function deriveGolden(): Promise<string> {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const row of loadLabelled()) {
    let captured: ModelInput | undefined;
    await classifyMessage(toMessage(row), {
      model: (input) => {
        captured = input;
        return Promise.resolve({ category: 'other', confidence: 0 });
      },
    });
    if (captured === undefined) continue;
    const key = JSON.stringify(captured);
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(
      JSON.stringify({
        id: row.id,
        input: captured,
        expected: { category: row.label, confidence: 1 },
        tags: [...row.tags, ...row.also_ok.map((c) => `also_ok:${c}`)],
      }),
    );
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await deriveGolden();
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) {
      console.error('golden.jsonl is stale: re-run src/classifier/derive-golden.ts');
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${String(text.trim().split('\n').length)} cases`);
  }
}
