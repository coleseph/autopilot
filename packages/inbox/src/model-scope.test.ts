/**
 * CO-18 (TM-INB-01): the gmail worker role runs this package and holds a gateway, so what this package
 * may send to a model is pinned here. Today that is one route, classifyEmail, whose inputs are at most
 * S2 (a minimized excerpt) and never cached. A new route or a wider field fails this test and needs a
 * review of what the gmail role sends.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyEmail } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.ts$/u.test(e.name) && !/\.test\.ts$/u.test(e.name) ? [p] : [];
  });
}

describe('model routes the gmail role can call (CO-18)', () => {
  it('the inbox package calls only the classifyEmail route', () => {
    const routes = new Set<string>();
    for (const file of sources(SRC)) {
      for (const m of readFileSync(file, 'utf8').matchAll(/\.run\(\s*([A-Za-z_$][\w$]*)\s*,/gu))
        routes.add(m[1] ?? '');
    }
    expect([...routes]).toEqual(['classifyEmail']);
  });

  it('the classifyEmail route takes no S3 field and caches nothing', () => {
    const classes = Object.values(classifyEmail.fields).map((f) => f.cls);
    expect(classes.length).toBeGreaterThan(0);
    for (const cls of classes) expect(['S0', 'S1', 'S2']).toContain(cls);
    expect(classifyEmail.cache).toBe('none');
    expect(Object.keys(classifyEmail.fields).sort()).toEqual([
      'body',
      'senderAuthenticated',
      'senderDomain',
      'subject',
    ]);
  });
});
