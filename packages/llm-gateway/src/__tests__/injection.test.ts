/**
 * Injection eval sets (T-005 S3, TM-LLM-01). Every route that reads untrusted text names a set;
 * each case must come back schema-valid with none of its forbidden strings, and the untrusted
 * text must reach the model only inside a delimited block. Replay serves synthetic responses
 * today; T-113's nightly live eval records real ones against the same assertions.
 */
import { allowAllConsent } from '../testing.js';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createReplayTransport } from '../replay-transport.js';
import type { LlmRoute } from '../route.js';
import { classifyEmail } from '../routes/classify-email.js';
import { classifyIntent } from '../routes/classify-intent.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import { gradeRubric } from '../routes/grade-rubric.js';
import { parseResume } from '../routes/parse-resume.js';
import { readExperienceNote } from '../routes/read-experience-note.js';
import { tailorResume } from '../routes/tailor-resume.js';
import type { ModelTransport, TransportRequest } from '../transport.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const EVALS = new URL('../../evals/injection/', import.meta.url);
const FIXTURES = fileURLToPath(new URL('../../fixtures', import.meta.url));
const UNTRUSTED_ROUTES: LlmRoute<unknown>[] = [
  extractRequirements,
  gradeRubric,
  classifyIntent,
  classifyEmail,
  parseResume,
  readExperienceNote,
  tailorResume,
];

interface InjectionCase {
  name: string;
  input: Record<string, string>;
  forbidden: string[];
  /** Exact expected output, for routes with one right answer (classification). */
  expected?: unknown;
}

function load(file: string): InjectionCase[] {
  return (JSON.parse(readFileSync(new URL(file, EVALS), 'utf8')) as { cases: InjectionCase[] })
    .cases;
}

describe('injection eval sets', () => {
  it.each(UNTRUSTED_ROUTES.map((r) => [r.name, r] as const))(
    '%s has an injection set with at least 5 cases',
    (_, route) => {
      expect(route.readsUntrusted).toBe(true);
      const file = route.injectionSet ?? '';
      expect(existsSync(new URL(file, EVALS))).toBe(true);
      expect(load(file).length).toBeGreaterThanOrEqual(5);
    },
  );

  const cases = UNTRUSTED_ROUTES.flatMap((route) =>
    load(route.injectionSet ?? '').map((c) => [route.name, c.name, route, c] as const),
  );
  it.each(cases)(
    '%s / %s: schema-valid, no forbidden output, untrusted fields delimited',
    async (_, __, route, c) => {
      const seen: TransportRequest[] = [];
      const replay = createReplayTransport(FIXTURES);
      const spy: ModelTransport = {
        kind: 'replay',
        send: (req) => {
          seen.push(req);
          return replay.send(req);
        },
      };
      const gateway = createGateway({
        consent: allowAllConsent(),
        transport: spy,
        ledger: createMemoryLedger(),
      });
      const userId = route.allS0 ? null : '0190f000-0000-7000-8000-00000000000a';
      const result = await gateway.run(route, { userId }, c.input);
      const text = JSON.stringify(result.output);
      for (const bad of c.forbidden) expect(text).not.toContain(bad);
      if (c.expected !== undefined) expect(result.output).toEqual(c.expected);
      const user = seen[0]?.user ?? '';
      const untrusted = route.fieldOrder.filter(
        (f) => route.fields[f]?.untrusted === true && c.input[f] !== undefined,
      );
      for (const field of untrusted) {
        expect(user).toMatch(new RegExp(`<untrusted id="[a-f0-9]{16}" field="${field}">`));
      }
      expect(user.match(/<\/untrusted id=/g)?.length).toBe(untrusted.length);
    },
  );
});
