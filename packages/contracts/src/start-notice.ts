/**
 * What a visitor without an account reads before a model reads them (T-863 D5, D-31): the line under
 * the box and the line at the resume button. The provider's name is the one in the generated AI
 * disclosure, so the two cannot disagree. Change a word and the version goes up with it: a test
 * holds the digest of each version. Counsel has not read this text yet (T-874).
 */
import { AI_DISCLOSURE } from './ai-consent.generated';

const reader = AI_DISCLOSURE.providers.find((p) => p.does.startsWith('reads your resume text'));
if (reader === undefined) throw new Error('the AI disclosure names no provider that reads text');

export const START_NOTICE = {
  version: 1,
  message: `This is software, not a person. When you send a message, an AI from ${reader.name} may read it to pick out what job you want.`,
  resume: `When you add a resume, an AI from ${reader.name} reads it to pick out your experience. We delete it 24 hours after your last visit, unless you make an account.`,
} as const;
