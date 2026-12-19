/**
 * Writes the draftOutreach golden set (T-604 §12 test 13): fixtures/evals/draftOutreach/
 * {golden.jsonl, rubric-outreach-note.md, eval.draft.json, README.md}. The gateway's injection set
 * already exists (packages/llm-gateway/evals/injection/draft-outreach.json). Recordings come only
 * from the AWS eval task, so the manifest stays a draft.
 *
 * Usage: `pnpm --filter @autopilot/evals exec tsx src/datasets/write-draft-outreach.ts [--check]`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goldenCases, RUBRIC, RUBRIC_NAME, type OutreachCase } from './draft-outreach.js';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const DIR = join(REPO, 'fixtures/evals/draftOutreach');

const goldenLine = (c: OutreachCase): string =>
  JSON.stringify({
    id: c.id,
    input: c.input,
    expected: c.expected,
    facts: c.input.facts,
    tags: [`persona-${c.persona}`, c.bucket],
  });

const MANIFEST = `{
  "route": "draftOutreach",
  "samples": {
    "replay": 1,
    "live": 3
  },
  "datasets": {
    "golden": {
      "file": "golden.jsonl",
      "minCases": 20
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
    },
    {
      "id": "banned",
      "on": ["golden"],
      "gate": {
        "min": 1
      }
    },
    {
      "id": "rubric",
      "rubric": "${RUBRIC_NAME}",
      "on": ["golden"],
      "gate": {
        "min": 0.8
      }
    }
  ],
  "costCapUsd": {
    "live": 2
  }
}
`;

const README = `# draftOutreach eval (T-604)

- **Generated files.** \`golden.jsonl\`, \`rubric-${RUBRIC_NAME}.md\` and \`eval.draft.json\` come from \`packages/evals/src/datasets/write-draft-outreach.ts\` (cases in \`draft-outreach.ts\`). Do not edit by hand. To regenerate, run \`pnpm --filter @autopilot/evals exec tsx src/datasets/write-draft-outreach.ts\`. The tests fail when a file is stale.
- **Data.** Five invented people (the tailorResume personas) x the four recipient buckets (hiring manager, recruiter, team member, role address) give 20 cases. Each bucket uses one of the persona's invented postings. The input is exactly what the outreach plan sends. It never has the recipient's name or address.
- **Ideal note.** Built by rule: the greeting token, a sentence naming the role and company, two first-person sentences that restate cited facts, the ask for that bucket, and a short close. At most 120 words. It is what \`checkOutreachDraft\` must accept.
- **Gates** (design §12 test 13): schema, provenance and banned phrases at 1.0; the \`${RUBRIC_NAME}\` rubric (specific, grounded, concise, tone, format) at 0.8 or more.
- **Injection set.** Lives with the gateway: \`packages/llm-gateway/evals/injection/draft-outreach.json\`.
- **Tests.** \`packages/evals/src/datasets/draft-outreach.test.ts\` checks, without a model:
  - every ideal note passes \`checkOutreachDraft\` with the plan's context, cites only supplied facts and is at most 120 words;
  - a planted invented claim (a number, an employer), a link, an address or a second greeting token is refused in all 20 cases;
  - the inputs and outputs parse against the route's schemas, and the files on disk are not stale.
- **Manifest.** It stays \`eval.draft.json\` until the AWS eval task records this route.
`;

export function draftOutreachFiles(): Map<string, string> {
  const files = new Map<string, string>();
  files.set(join(DIR, 'golden.jsonl'), `${goldenCases().map(goldenLine).join('\n')}\n`);
  files.set(join(DIR, `rubric-${RUBRIC_NAME}.md`), RUBRIC);
  files.set(join(DIR, 'eval.draft.json'), MANIFEST);
  files.set(join(DIR, 'README.md'), README);
  return files;
}

export function staleDraftOutreachFiles(files = draftOutreachFiles()): string[] {
  return [...files]
    .filter(([p, text]) => !existsSync(p) || readFileSync(p, 'utf8') !== text)
    .map(([p]) => p);
}

function main(): void {
  const files = draftOutreachFiles();
  if (process.argv.includes('--check')) {
    const stale = staleDraftOutreachFiles(files);
    for (const p of stale) process.stderr.write(`stale: ${p}\n`);
    process.exit(stale.length === 0 ? 0 : 1);
  }
  mkdirSync(DIR, { recursive: true });
  for (const [p, text] of files) writeFileSync(p, text);
  process.stdout.write(`wrote ${String(files.size)} files\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
