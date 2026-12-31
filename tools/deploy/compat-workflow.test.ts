import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (p: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8');
const compat = read('.github/workflows/compat.yml');
const ci = read('.github/workflows/ci.yml');

describe('the compatibility workflow (T-815)', () => {
  it('T-815 AC 3: the rehearsal runs nightly and on PRs that touch migrations', () => {
    expect(compat).toMatch(/\n {2}schedule:\n {4}- cron: '/u);
    expect(compat).toMatch(/\n {2}workflow_call:/u);
    // Like the other heavy jobs it waits for `tested` and skips when the queue already tested the tree
    // or the run is a short one (T-887).
    expect(ci).toMatch(
      /\n {2}compat:\n {4}needs: tested\n {4}if: \$\{\{ !cancelled\(\) && needs\.tested\.outputs\.done != 'true' && needs\.tested\.outputs\.light != 'true' \}\}\n {4}uses: \.\/\.github\/workflows\/compat\.yml/u,
    );
    const rehearsal = compat.slice(
      compat.indexOf('\n  rollback-rehearsal:\n'),
      compat.indexOf('\n  compat:\n'),
    );
    expect(rehearsal).toContain("needs.targets.outputs.run == 'true'");
    expect(rehearsal).toContain('tools/system-test/journey.system.test.ts');
    expect(rehearsal).toContain(String.raw`-t '\b[1-5]\. '`);
    // The path filter that decides `run` on a PR, and that every other trigger runs unconditionally.
    const m = /grep -qE '(\^\(packages[^']+)'/u.exec(compat);
    expect(m).not.toBeNull();
    const filter = new RegExp(m?.[1] ?? '', 'u');
    expect(filter.test('packages/db/migrations/0100_x.sql')).toBe(true);
    expect(filter.test('packages/db/migrations/meta/_journal.json')).toBe(true);
    expect(filter.test('packages/db/src/schema/jobs.ts')).toBe(true);
    expect(filter.test('tools/deploy/compat.ts')).toBe(true);
    expect(filter.test('.github/workflows/compat.yml')).toBe(true);
    expect(filter.test('apps/web/src/a.ts')).toBe(false);
    // Nightly and manual runs always check; a push to main compares with the commit before it.
    expect(compat).toContain('[ "$EVENT" = "schedule" ] || [ "$EVENT" = "workflow_dispatch" ]');
    expect(compat).toContain('github.event.before');
  });

  it('feeds ci-ok through one gate job that counts a skipped job as passing and a failed one as not', () => {
    const gate = compat.slice(compat.indexOf('\n  compat:\n'), compat.indexOf('\n  report:\n'));
    expect(gate).toContain('if: ${{ always() }}');
    for (const job of ['targets', 'compat-static', 'compat-suite', 'rollback-rehearsal']) {
      expect(gate).toContain(job);
    }
    expect(gate).toContain("grep -qvxE 'success|skipped'");
  });

  it('runs every shard it splits the suite into, here and in ci.yml', () => {
    const gate = ci.slice(ci.indexOf('\n  integration:\n'), ci.indexOf('\n  coverage:\n'));
    for (const [text, variable] of [
      [compat, '$SHARD'],
      [gate, '${SHARD}'],
    ] as const) {
      const shards = (/shard: \[([\d, ]+)\]/u.exec(text)?.[1] ?? '').split(',').map(Number);
      expect(shards).toEqual(shards.map((_, i) => i + 1));
      expect(text).toContain(`--shard="${variable}/${String(shards.length)}"`);
    }
  });

  it('grants only what it reads: contents and deployments, no secrets, no write access', () => {
    expect(compat).not.toMatch(/secrets\./u);
    expect(compat).not.toMatch(/(?<!issues): write/u);
    expect(compat).toContain('deployments: read');
    expect(ci).toMatch(
      /compat:\n(?: {4}(?:needs|if):[^\n]+\n)+ {4}uses: [^\n]+\n {4}permissions:\n {6}contents: read\n {6}deployments: read/u,
    );
  });
});
