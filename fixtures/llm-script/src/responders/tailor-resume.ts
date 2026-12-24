/**
 * tailorResume: echoes each role's offered facts as bullets citing that fact, in input order. It
 * adds nothing the facts do not say, so the provenance validator keeps every bullet.
 */
import type { TailorResumeOutput } from '@autopilot/llm-gateway';
import { clip, list, text, type Input } from './util.js';

export function tailorResume(input: Input): TailorResumeOutput {
  const facts = list(input, 'facts');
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
