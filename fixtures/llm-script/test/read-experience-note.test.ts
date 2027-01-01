/** The scripted readExperienceNote responder (T-741), run through the real gateway and `validateNote`. */
import { nextQuestion, validateNote } from '@autopilot/core';
import { createGateway, createMemoryLedger, readExperienceNote } from '@autopilot/llm-gateway';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt } from 'vitest';
import { createSystemTestTransport } from '../src/index.js';

const it = originIt(vitestIt);
const USER = '0190f000-0000-7000-8000-00000000000a';
const WORDS = 'I ran the club budget in Excel. We paid for two trips with it.';

async function read(words: string) {
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: createSystemTestTransport(),
    ledger: createMemoryLedger(),
  });
  const res = await gateway.run(readExperienceNote, { userId: USER }, { words });
  return res.output;
}

describe('readExperienceNote responder', () => {
  it('splits the words into a did line and a result line, each quoted from the words', async () => {
    const proposal = await read(WORDS);
    const valid = validateNote(proposal, WORDS);
    expect(valid.facts.map((f) => [f.about, f.rewritten])).toEqual([
      ['did', false],
      ['result', false],
    ]);
    expect(valid.title).toBeNull();
    expect(nextQuestion(valid, 1)).toBeNull();
  });

  it('asks the did question when nothing starts with "I"', async () => {
    const words = 'The club raised money for new lights.';
    expect(nextQuestion(validateNote(await read(words), words), 1)).toBe('did');
  });
});
