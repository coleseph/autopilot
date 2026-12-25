import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildReport,
  checkShards,
  CORE_JOURNEY,
  journeyFilesIn,
  parseFiles,
  parseTimings,
  splitProcessLogs,
  summaryMarkdown,
} from './report.js';

const SCRIPT = fileURLToPath(new URL('./report.ts', import.meta.url));

// The shape the stack (padEnd(10)) and the journey's afterAll print, with vitest's own lines.
const RUN = [
  'stdout | tools/system-test/journey.system.test.ts > core journey (T-728)',
  '[api]     {"level":30,"msg":"listening"}',
  '[web]     \u001b[32m✓\u001b[39m Ready in 4.1s',
  '[general] {"level":30,"msg":"worker ready"}',
  '[privacy] {"level":30,"msg":"worker ready"}',
  '[api]     [egress-guard] refusals=0',
  '[egress-guard] refusals=0',
  '[system] sign in: 812 ms',
  '[system] import reaches review: 14210 ms',
  ' ✓ tools/system-test/journey.system.test.ts (9 tests) 212345ms',
  '      Tests  9 passed (9)',
].join('\n');

describe('system test report (T-728 D11)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('reads the step timings the journey prints', () => {
    expect(parseTimings(RUN)).toEqual([
      { step: 'sign in', ms: 812 },
      { step: 'import reaches review', ms: 14210 },
    ]);
  });

  it('splits the process lines by process and keeps harness lines out', () => {
    const logs = splitProcessLogs(RUN);
    expect([...logs.keys()].sort()).toEqual(['api', 'general', 'privacy', 'web']);
    expect(logs.get('api')).toEqual([
      '{"level":30,"msg":"listening"}',
      '[egress-guard] refusals=0',
    ]);
    expect(logs.get('web')).toEqual(['✓ Ready in 4.1s']);
  });

  it('flags a run over the 10 minute budget', () => {
    expect(buildReport(RUN, 599_000).withinBudget).toBe(true);
    expect(buildReport(RUN, 600_001).withinBudget).toBe(false);
    expect(summaryMarkdown(buildReport(RUN, 600_001))).toContain('**over budget**');
  });

  it('writes a table row per step and escapes table syntax', () => {
    const md = summaryMarkdown(buildReport('[system] a | b: 5 ms', 1000));
    expect(md).toContain('| a \\| b | 0.0 s |');
    expect(summaryMarkdown(buildReport('', 1000))).toContain('ran in another shard');
    expect(
      summaryMarkdown(buildReport('tools/system-test/journey.system.test.ts', 1000)),
    ).toContain('No step timings');
  });

  it('writes timings.json, per-process logs and the step summary, and fails over budget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-report-'));
    dirs.push(dir);
    const log = join(dir, 'run.log');
    const summary = join(dir, 'summary.md');
    writeFileSync(log, RUN);
    const run = (elapsed: string) =>
      spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, log, dir, elapsed], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', GITHUB_STEP_SUMMARY: summary },
        timeout: 20_000,
      });
    expect(run('212345').status).toBe(0);
    const json = JSON.parse(readFileSync(join(dir, 'timings.json'), 'utf8')) as {
      steps: unknown[];
      withinBudget: boolean;
    };
    expect(json.steps).toHaveLength(2);
    expect(json.withinBudget).toBe(true);
    expect(readFileSync(join(dir, 'logs', 'general.log'), 'utf8')).toContain('worker ready');
    expect(readFileSync(summary, 'utf8')).toContain('| import reaches review | 14.2 s |');
    const over = run('700000');
    expect(over.status).toBe(1);
    expect(over.stderr).toContain('over the 600.0 s budget');
    expect(run('soon').status).toBe(2);
  });

  it('fails a run that printed no step timings, so a skipped journey cannot pass', () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-report-'));
    dirs.push(dir);
    const log = join(dir, 'run.log');
    writeFileSync(
      log,
      ' ↓ tools/system-test/journey.system.test.ts (5 tests | 5 skipped)\n      Tests  5 skipped (5)\n',
    );
    const res = spawnSync(
      process.execPath,
      ['--experimental-strip-types', SCRIPT, log, dir, '1000'],
      { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' }, timeout: 20_000 },
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('skipped');
  });

  const runOn = (dir: string, text: string) => {
    const log = join(dir, 'run.log');
    writeFileSync(log, text);
    return spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, log, dir, '1000'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '' },
      timeout: 20_000,
    });
  };

  it('passes a shard whose journeys ran without the core journey (T-810 shards)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-report-'));
    dirs.push(dir);
    const res = runOn(
      dir,
      [
        ' \u001b[32m✓\u001b[39m |system| tools/system-test/sessions.system.test.ts (7 tests) 32515ms',
        '\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m7 passed\u001b[39m\u001b[22m\u001b[90m (7)\u001b[39m',
      ].join('\n'),
    );
    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);
  });

  it('fails a shard where any journey was skipped, or the core journey printed no timings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-report-'));
    dirs.push(dir);
    const skipped = runOn(dir, '      Tests  6 passed | 1 skipped (7)\n');
    expect(skipped.status).toBe(1);
    expect(skipped.stderr).toContain('skipped');
    const none = runOn(dir, '      Tests  no tests\n');
    expect(none.status).toBe(1);
    const core = runOn(
      dir,
      ' ✓ |system| tools/system-test/journey.system.test.ts (10 tests) 1ms\n      Tests  10 passed (10)\n',
    );
    expect(core.status).toBe(1);
    expect(core.stderr).toContain('no journey step ran');
  });
});

describe('every journey file runs once across the shards (T-810 AC 2)', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const JOURNEYS = ['tools/system-test/a.system.test.ts', CORE_JOURNEY];
  const core = { files: [CORE_JOURNEY], coreJourney: true, steps: [{ step: 'sign in', ms: 1 }] };
  const other = { files: ['tools/system-test/a.system.test.ts'], coreJourney: false, steps: [] };

  it('reads which files a shard ran from vitest per-file lines, coloured or not', () => {
    expect(
      parseFiles(
        [
          ' \u001b[32m✓\u001b[39m |system| tools/system-test/sessions.system.test.ts (7 tests) 32515ms',
          ' × |system| tools/system-test/caps.system.test.ts (4 tests | 1 failed) 1ms',
          // With colour (CI), vitest draws the project as a badge, not `|system|`: copied from a CI log.
          ' \u001b[32m✓\u001b[39m \u001b[30m\u001b[43m system \u001b[49m\u001b[39m tools/system-test/browse.system.test.ts \u001b[2m(\u001b[22m\u001b[2m5 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[33m 37576\u001b[2mms\u001b[22m\u001b[39m',
          '   ✓ 1. a user onboards 13004ms',
          'stdout | tools/system-test/privacy.system.test.ts > journey 4',
        ].join('\n'),
      ),
    ).toEqual([
      'tools/system-test/browse.system.test.ts',
      'tools/system-test/caps.system.test.ts',
      'tools/system-test/sessions.system.test.ts',
    ]);
    expect(buildReport(RUN, 1).files).toEqual([CORE_JOURNEY]);
  });

  it('passes when each file ran in exactly one shard and the core journey timed its steps', () => {
    expect(checkShards([core, other], JOURNEYS)).toEqual([]);
  });

  it('fails a file that ran nowhere, twice, or is not on disk, and a core journey without timings', () => {
    expect(checkShards([core], JOURNEYS)).toEqual([
      'tools/system-test/a.system.test.ts ran in no shard',
    ]);
    expect(checkShards([core, other, other], JOURNEYS)).toEqual([
      'tools/system-test/a.system.test.ts ran in 2 shards',
    ]);
    expect(
      checkShards(
        [core, other, { ...other, files: ['tools/system-test/gone.system.test.ts'] }],
        JOURNEYS,
      ),
    ).toEqual(['tools/system-test/gone.system.test.ts is not a journey file on disk']);
    expect(checkShards([{ ...core, steps: [] }, other], JOURNEYS)).toEqual([
      'the core journey printed no step timings in any shard',
    ]);
    expect(checkShards([], JOURNEYS)).toContain('no shard report found');
  });

  it('lists the journey files in the repository, the core one included', () => {
    const files = journeyFilesIn(ROOT);
    expect(files).toContain(CORE_JOURNEY);
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const f of files) expect(f).toMatch(/^tools\/system-test\/[a-z0-9-]+\.system\.test\.ts$/);
  });

  it('the CLI reads every shard artifact and fails on a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-shards-'));
    try {
      const write = (name: string, r: object) => {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, 'timings.json'), JSON.stringify(r));
      };
      const all = journeyFilesIn(ROOT);
      write('system-timings-1-1', { ...core, files: all.slice(0, 1).concat(CORE_JOURNEY) });
      const run = () =>
        spawnSync(
          process.execPath,
          ['--experimental-strip-types', SCRIPT, '--check-shards', dir, ROOT],
          {
            encoding: 'utf8',
          },
        );
      const missing = run();
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('ran in no shard');
      write('system-timings-1-2', {
        ...other,
        files: all.filter((f) => f !== CORE_JOURNEY && f !== all[0]),
      });
      const ok = run();
      expect(ok.stderr).toBe('');
      expect(ok.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
