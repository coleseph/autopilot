import { describe, expect, it } from 'vitest';
import type { CachedMapping, FormField, FormSchema } from '@autopilot/ats-core';
import type { NewFieldMapping } from '@autopilot/db';
import { resolveFieldIntents, type QuestionMatcher } from './fields.js';

const f = (key: string, over: Partial<FormField> = {}): FormField => ({
  key,
  signature: `sig:${key}`,
  label: key,
  family: 'text',
  answerType: 'text',
  options: [],
  required: false,
  section: 'custom',
  sensitivity: 'S1',
  ...over,
});
const schema: FormSchema = {
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    f('email', { knownIntent: 'email' }),
    f('reviewed'),
    f('confident'),
    f('new question'),
    f('gibberish'),
    f('odd', { family: 'unsupported' }),
  ],
};

function deps(rows: CachedMapping[]) {
  const recorded: NewFieldMapping[] = [];
  const asked: string[] = [];
  const matcher: QuestionMatcher = {
    match: (q) => {
      asked.push(q);
      return Promise.resolve(
        q === 'new question'
          ? { kind: 'matched', intent: 'how_did_you_hear', confidence: 0.91, method: 'model' }
          : { kind: 'unknown' },
      );
    },
  };
  return {
    recorded,
    asked,
    deps: {
      matcher,
      store: {
        lookup: () => Promise.resolve(rows),
        record: (m: NewFieldMapping) => {
          recorded.push(m);
          return Promise.resolve(true);
        },
      },
    },
  };
}

describe('resolveFieldIntents', () => {
  it('vendor names are exact, cache rows skip the model, new shapes are matched once and cached', async () => {
    const t = deps([
      {
        signature: 'sig:reviewed',
        intentKey: 'veteran_status',
        confidence: 0.7,
        evidenceCount: 0,
        reviewed: true,
      },
      {
        signature: 'sig:confident',
        intentKey: 'remote_preference',
        confidence: 0.97,
        evidenceCount: 9,
        reviewed: false,
      },
    ]);
    const out = await resolveFieldIntents(t.deps, schema);
    expect(out.map((o) => [o.signature, o.intentKey, o.method, o.exact, o.trust])).toEqual([
      ['sig:email', 'email', 'vendor', true, 'exact'],
      ['sig:reviewed', 'veteran_status', 'cache', true, 'exact'],
      ['sig:confident', 'remote_preference', 'cache', false, 'trusted'],
      ['sig:new question', 'how_did_you_hear', 'model', false, 'suggested'],
      ['sig:gibberish', null, 'none', false, 'none'],
      ['sig:odd', null, 'none', false, 'none'],
    ]);
    expect(t.asked).toEqual(['new question', 'gibberish']);
    expect(t.recorded).toEqual([
      {
        signature: 'sig:new question',
        intentKey: 'how_did_you_hear',
        method: 'model',
        confidence: 0.91,
      },
    ]);
  });
});
