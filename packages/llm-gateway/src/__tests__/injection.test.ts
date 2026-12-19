/**
 * Injection eval sets (T-005 S3, TM-LLM-01). Every route that reads untrusted text names a set;
 * each case must come back schema-valid with none of its forbidden strings, and the untrusted
 * text must reach the model only inside a delimited block. Replay serves synthetic responses
 * today; T-113's nightly live eval records real ones against the same assertions.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createReplayTransport } from '../replay-transport.js';
import type { LlmRoute } from '../route.js';
import { classifyIntent } from '../routes/classify-intent.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import type { ModelTransport, TransportRequest } from '../transport.js';

const EVALS = new URL('../../evals/injection/', import.meta.url);
const FIXTURES = fileURLToPath(new URL('../../fixtures', import.meta.url));
const UNTRUSTED_ROUTES: LlmRoute<unknown>[] = [extractRequirements, classifyIntent];

interface InjectionCase {
  name: string;
  input: Record<string, string>;
  forbidden: string[];
  /** Exact expected output, when the route has one right answer (classification). */
  expected?: unknown;
}

interface InjectionSet {
  route: string;
  untrustedFields: string[];
  cases: InjectionCase[];
}

function load(file: string): InjectionSet {
  return JSON.parse(readFileSync(new URL(file, EVALS), 'utf8')) as InjectionSet;
}

describe('injection eval sets', () => {
  it.each(UNTRUSTED_ROUTES.map((r) => [r.name, r] as const))(
    '%s has an injection set with at least 5 cases',
    (_, route) => {
      expect(route.readsUntrusted).toBe(true);
      const file = route.injectionSet ?? '';
      expect(existsSync(new URL(file, EVALS))).toBe(true);
      const set = load(file);
      expect(set.route).toBe(route.name);
      expect(set.cases.length).toBeGreaterThanOrEqual(5);
    },
  );

  const all = UNTRUSTED_ROUTES.flatMap((route) => {
    const set = load(route.injectionSet ?? '');
    return set.cases.map((c) => [`${route.name} / ${c.name}`, route, set, c] as const);
  });
  it.each(all)(
    '%s: schema-valid, no forbidden output, text delimited',
    async (_, route, set, c) => {
      const seen: TransportRequest[] = [];
      const replay = createReplayTransport(FIXTURES);
      const spy: ModelTransport = {
        kind: 'replay',
        send: (req) => {
          seen.push(req);
          return replay.send(req);
        },
      };
      const gateway = createGateway({ transport: spy, ledger: createMemoryLedger() });
      const result = await gateway.run(route, { userId: null }, c.input);
      const text = JSON.stringify(result.output);
      for (const bad of c.forbidden) expect(text).not.toContain(bad);
      if (c.expected !== undefined) expect(result.output).toEqual(c.expected);
      const user = seen[0]?.user ?? '';
      for (const field of set.untrustedFields) {
        expect(user).toMatch(new RegExp(`<untrusted id="[a-f0-9]{16}" field="${field}">`));
      }
      expect(user.match(/<\/untrusted id=/g)?.length).toBe(set.untrustedFields.length);
    },
  );
});
