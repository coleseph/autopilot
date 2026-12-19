/**
 * Writes the answerFreeText golden set (T-404 carry-over): fixtures/evals/answerFreeText/
 * {golden.jsonl, eval.draft.json, README.md}. The gateway's injection set already exists
 * (packages/llm-gateway/evals/injection/answer-free-text.json). Recordings come only from the
 * AWS eval task, so the manifest stays a draft.
 *
 * Usage: `pnpm --filter @autopilot/evals exec tsx src/datasets/write-answer-free-text.ts [--check]`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goldenCases, type FreeTextCase } from './answer-free-text.js';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const DIR = join(REPO, 'fixtures/evals/answerFreeText');

const goldenLine = (c: FreeTextCase): string =>
  JSON.stringify({
    id: c.id,
    input: c.input,
    expected: c.expected,
    facts: c.facts.map((f) => ({ id: f.id, text: f.text })),
    tags: [`persona-${c.persona}`, c.intent],
  });

const MANIFEST = `{
  "route": "answerFreeText",
  "samples": {
    "replay": 1,
    "live": 3
  },
  "datasets": {
    "golden": {
      "file": "golden.jsonl",
      "minCases": 40
    }
  },
  "graders": [
    {
      "id": "schema",
      "on": ["golden"],
      "gate": {
        "min": 1
      }
    },
    {
      "id": "provenance",
      "on": ["golden"],
      "gate": {
        "min": 1
      }
    }
  ],
  "costCapUsd": {
    "live": 2
  }
}
`;

const README = `# answerFreeText eval (T-404)

- **Generated files.** \`golden.jsonl\` and \`eval.draft.json\` come from \`packages/evals/src/datasets/write-answer-free-text.ts\` (cases in \`answer-free-text.ts\`). Do not edit by hand. To regenerate, run \`pnpm --filter @autopilot/evals exec tsx src/datasets/write-answer-free-text.ts\`. The tests fail when a file is stale.
- **Data.** Five invented people (the tailorResume personas) x four invented postings x the two composable intents (\`why_this_role\`, \`describe_project\`) give 40 golden cases. The input is exactly what the worker sends: the question, the selected facts, the posting, voice and length limit.
- **Ideal output.** Built by rule from the facts: first-person \`experience\` sentences that cite their fact, plus one \`context\` sentence that names the company and job title (why-this-role only). It is what \`checkComposedAnswer\` must accept with nothing dropped.
- **Injection set.** Lives with the gateway: \`packages/llm-gateway/evals/injection/answer-free-text.json\`.
- **Tests.** \`packages/evals/src/datasets/answer-free-text.test.ts\` checks, without a model:
  - every ideal output passes the validator with nothing dropped and at least one cited fact;
  - a planted fabricated claim (an invented number, an invented employer, a leadership claim) is dropped in all 40 cases;
  - the inputs parse against the route's field schemas, and S3-classified values never appear.
- **Manifest.** It stays \`eval.draft.json\` until the AWS eval task records this route.
`;

export function answerFreeTextFiles(): Map<string, string> {
  const files = new Map<string, string>();
  files.set(join(DIR, 'golden.jsonl'), `${goldenCases().map(goldenLine).join('\n')}\n`);
  files.set(join(DIR, 'eval.draft.json'), MANIFEST);
  files.set(join(DIR, 'README.md'), README);
  return files;
}

export function staleAnswerFreeTextFiles(files = answerFreeTextFiles()): string[] {
  return [...files]
    .filter(([p, text]) => !existsSync(p) || readFileSync(p, 'utf8') !== text)
    .map(([p]) => p);
}

function main(): void {
  const files = answerFreeTextFiles();
  if (process.argv.includes('--check')) {
    const stale = staleAnswerFreeTextFiles(files);
    for (const p of stale) process.stderr.write(`stale: ${p}\n`);
    process.exit(stale.length === 0 ? 0 : 1);
  }
  mkdirSync(DIR, { recursive: true });
  for (const [p, text] of files) writeFileSync(p, text);
  process.stdout.write(`wrote ${String(files.size)} files\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
