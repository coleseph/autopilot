import { z } from 'zod';
import { strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/** Voice profile contracts (T-209): optional writing samples, extracted style features, user banned phrases. */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const StyleFeaturesOut = z.object({
  version: z.number().int(),
  sampleCount: z.number().int(),
  wordCount: z.number().int(),
  reliable: z.boolean(),
  avgSentenceWords: z.number(),
  avgWordLength: z.number(),
  contractionsPer100: z.number(),
  firstPersonPer100: z.number(),
  questionsPer100Sentences: z.number(),
  exclamationsPer100Sentences: z.number(),
  bulletLineShare: z.number(),
  usesEmDash: z.boolean(),
  formality: z.enum(['casual', 'neutral', 'formal']),
});

export const VoiceProfileOut = z.object({
  styleFeatures: StyleFeaturesOut.nullable(),
  userBannedPhrases: z.array(z.string()),
  globalBannedPhrases: z.array(z.string()),
});
export type VoiceProfileOut = z.infer<typeof VoiceProfileOut>;

export const voiceGet = defineContract({
  id: 'voice.get',
  method: 'GET',
  path: '/v1/voice',
  response: VoiceProfileOut,
  auth: withMobile(AUTH_WEB),
});

export const voiceBannedPut = defineContract({
  id: 'voice.putBannedPhrases',
  method: 'PUT',
  path: '/v1/voice/banned-phrases',
  body: strict({ phrases: z.array(z.string().max(200)).max(200) }),
  response: VoiceProfileOut,
  auth: withMobile(AUTH_WEB),
});

/** Replaces the stored features with ones computed from these samples. The text itself is not kept. */
export const voiceSamplesPut = defineContract({
  id: 'voice.putSamples',
  method: 'PUT',
  path: '/v1/voice/samples',
  body: strict({ samples: z.array(z.string().min(50).max(20_000)).min(1).max(5) }),
  response: VoiceProfileOut,
  auth: withMobile(AUTH_WEB),
});

export const voiceSamplesDelete = defineContract({
  id: 'voice.deleteSamples',
  method: 'DELETE',
  path: '/v1/voice/samples',
  response: VoiceProfileOut,
  auth: withMobile(AUTH_WEB),
});
