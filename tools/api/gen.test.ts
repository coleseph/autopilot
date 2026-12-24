/**
 * `pnpm gen:api:check` must cover every generated API file. sensitive-fields.ts (the column names kept out of
 * path and query parameters, T-108 rule 4) is generated from the classification register by a Python script and
 * was not in the check, so it drifted when CO-20 and CO-24 added `salt` and `canon_hmac`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generate } from './gen';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('gen:api', () => {
  it('generates the sensitive field list too, so gen:api:check sees it drift', async () => {
    const files = await generate();
    const listed = Object.keys(files).map((f) => path.relative(root, f));
    expect(listed).toContain('packages/contracts/src/generated/sensitive-fields.ts');
  });

  it('every generated file equals the committed one', async () => {
    for (const [file, content] of Object.entries(await generate()))
      expect(readFileSync(file, 'utf8'), path.relative(root, file)).toBe(content);
  });
});
