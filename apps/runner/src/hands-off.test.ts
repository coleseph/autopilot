/**
 * T-1022 AC 6 (ADR-0034, Security's ruling of 2027-01-01, condition 6 and answer 4): the runner
 * is a stock browser that leaves a bot check alone. Two pins: the options the browser and its
 * context are started with, and a read of the runner's own source for anything that would read a
 * check's answer or dress the browser up.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launch } }));

const { launchBrowser, opener } = await import('./browser.js');

const prod = { env: 'prod', isProd: true, reasons: ['test'] } as const;

describe('T-1022 AC 6: the browser is stock and nothing is done for a check', () => {
  it('launches Chromium with exactly these options', async () => {
    launch.mockResolvedValue({});
    await launchBrowser({ deployment: prod });
    // No user agent, no arguments, no stealth: headless, and the sandbox the container replaces.
    expect(launch.mock.calls).toEqual([[{ headless: true, chromiumSandbox: false }]]);
  });

  it('opens a context with exactly these options, and adds no script in production', async () => {
    const context = {
      on: vi.fn(),
      route: vi.fn(() => Promise.resolve()),
      addInitScript: vi.fn(),
      newPage: vi.fn(() =>
        Promise.resolve({ goto: () => Promise.resolve(), url: () => 'https://x.example/' }),
      ),
      close: () => Promise.resolve(),
    };
    const browser = { newContext: vi.fn(() => Promise.resolve(context)) };
    await opener(browser as never, { deployment: prod })(
      'https://boards.greenhouse.io/acme/jobs/1',
      'boards.greenhouse.io',
    );
    // No user agent, locale, time zone, screen, headers or address of our choosing.
    expect(browser.newContext.mock.calls).toEqual([
      [{ acceptDownloads: false, serviceWorkers: 'block' }],
    ]);
    expect(context.addInitScript).not.toHaveBeenCalled();
  });

  it("the runner's source reads no check answer and sets nothing to look like a person", () => {
    const dir = import.meta.dirname;
    const files = readdirSync(dir, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files).toContain('run.ts');
    const banned = [
      // A check's answer fields may be named nowhere but the detector: that gate is
      // tools/ci/challenge-rules.test.ts with Semgrep (T-954 AC 4). Here: any read of a field's value.
      /\binputValue\(|\.evaluate\(|\$eval\(/u,
      // Dressing the browser up, or pacing actions like a person.
      /userAgent|extraHTTPHeaders|setExtraHTTPHeaders|timezoneId|geolocation|\blocale:|\bviewport:/u,
      /stealth|webdriver|waitForTimeout|slowMo|\bdelay:/u,
    ];
    for (const f of files) {
      // Code only: the comments say what the runner does not do, in these same words.
      const text = readFileSync(join(dir, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//gu, '')
        .replace(/^\s*\/\/.*$/gmu, '');
      for (const re of banned) expect(re.test(text), `${f} matches ${String(re)}`).toBe(false);
    }
  });
});
