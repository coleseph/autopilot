/**
 * tailorResume: echoes each role's offered facts as bullets citing that fact, in input order. It
 * adds nothing the facts do not say, so the provenance validator keeps every bullet.
 *
 * T-810 journey 6: an offered fact containing FIXTURE_FAIL_MODEL gets a reply that does not match
 * the route's output schema, the way a misbehaving model's would. The gateway's own validation
 * (and its retry policy) turns that into the failure the draft workflow sees; nothing here
 * short-circuits it. The marker is pure input, so the same input always fails the same way.
 */
import type { TailorResumeOutput } from '@autopilot/llm-gateway';
import { clip, list, text, type Input } from './util.js';

/** In a fact's text, makes the scripted tailor reply fail the route schema (T-810 journey 6). */
export const FIXTURE_FAIL_MODEL = 'FIXTURE_FAIL_MODEL';

/** Not a TailorResumeOutput: `sections` must be an array. */
const OFF_SCHEMA = { summary: null, sections: 'scripted failure', skills: [] } as const;

export function tailorResume(input: Input): TailorResumeOutput | typeof OFF_SCHEMA {
  const facts = list(input, 'facts');
  if (facts.some((f) => text(f, 'text').includes(FIXTURE_FAIL_MODEL))) return OFF_SCHEMA;
  const sections: TailorResumeOutput['sections'] = [];
  for (const role of list(input, 'roles')) {
    const roleId = text(role, 'id');
    const bullets = facts
      .filter((f) => text(f, 'roleId') === roleId && text(f, 'text').trim().length >= 3)
      .slice(0, 6)
      .map((f) => ({ text: clip(text(f, 'text'), 300), factIds: [text(f, 'id')] }));
    if (bullets.length > 0) sections.push({ roleId, bullets });
  }
  const skills = Array.isArray(input['skills'])
    ? input['skills'].filter((s): s is string => typeof s === 'string' && s !== '').slice(0, 20)
    : [];
  return { summary: null, sections, skills };
}
