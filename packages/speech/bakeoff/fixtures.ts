/**
 * The 24 bake-off fixtures (design section 9): eight behavioural answers, each in three
 * variants: fluent, with scripted fillers, and fast with an accented voice. The texts are written
 * for testing; no real user audio is used. `synthesize.ts` turns them into audio with Amazon Polly
 * where credentials exist; the reference text is what the script says, fillers included.
 */
export type FixtureKind = 'fluent' | 'fillers' | 'fast_accented';

export interface Fixture {
  readonly id: string;
  readonly kind: FixtureKind;
  /** What the voice says, fillers spelled out. */
  readonly script: string;
  /** Fillers inserted into the script. */
  readonly scriptedFillers: number;
  readonly voice: string;
  /** SSML prosody rate. */
  readonly rate: 'medium' | 'x-fast';
  /** Seconds of speech, estimated at 150 wpm, for the 2-minute turnaround budget. */
  readonly approxSeconds: number;
}

const ANSWERS: readonly string[] = [
  'Last spring our checkout page started timing out during sales. I owned the fix. I added a Redis cache and moved the slowest query into a background job. Median latency fell by forty percent and the weekly pages stopped.',
  'A teammate and I disagreed about rewriting the billing service. I wrote a short comparison of cost and risk and we agreed to migrate one endpoint first. It shipped in three weeks with no incidents and we kept the old code as a fallback.',
  'When our main database ran out of disk at midnight I was on call. I paused the batch jobs, expanded the volume, and wrote the incident review the next day. Afterwards I added a disk alarm at seventy percent so nobody is surprised again.',
  'I mentored a new engineer who struggled with code review. We paired twice a week and I asked her to summarize each change before asking for feedback. After two months her reviews needed half as many rounds.',
  'Our mobile app had a crash rate of two percent. I grouped the crashes by device and found one image library responsible. Replacing it dropped crashes under half a percent within one release.',
  'A customer reported wrong invoice totals. I reproduced the bug with their data, found a rounding error in tax calculation, fixed it, and wrote a test that covers every currency we support. I also emailed the customer the corrected invoice.',
  'I led the move from manual deploys to a pipeline. I mapped each manual step, automated the safe ones first, and trained the team in a one hour session. Deploy time dropped from ninety minutes to twelve.',
  'We had to cut scope to hit a launch date. I listed features by user impact, proposed dropping the two lowest, and got the product manager to agree. We launched on time and shipped the dropped features a month later.',
];

const VOICES = ['Joanna', 'Matthew', 'Amy', 'Brian', 'Kendra', 'Joey', 'Ivy', 'Justin'] as const;
const ACCENTED = [
  'Aditi',
  'Raveena',
  'Emma',
  'Nicole',
  'Russell',
  'Geraint',
  'Salli',
  'Kimberly',
] as const;

/** Adds um, you know, uh and um to the first four sentences, deterministically. */
export function withFillers(text: string): { script: string; fillers: number } {
  const sentences = text.split('. ');
  const out = sentences.map((s, i) => {
    if (i === 0) return `Um, ${s}`;
    if (i === 1) {
      const words = s.split(' ');
      return [...words.slice(0, 3), 'you know', ...words.slice(3)].join(' ');
    }
    if (i === 2) return `Uh, ${s}`;
    if (i === 3) return `Um, ${s}`;
    return s;
  });
  const script = out.join('. ');
  const fillers = (script.match(/\bum\b|\buh\b|you know/gi) ?? []).length;
  return { script, fillers };
}

const seconds = (text: string): number => Math.round((text.split(/\s+/).length / 150) * 60);

export const FIXTURES: readonly Fixture[] = ANSWERS.flatMap((text, i) => {
  const n = String(i + 1).padStart(2, '0');
  const withF = withFillers(text);
  return [
    {
      id: `fluent-${n}`,
      kind: 'fluent' as const,
      script: text,
      scriptedFillers: 0,
      voice: VOICES[i] ?? 'Joanna',
      rate: 'medium' as const,
      approxSeconds: seconds(text),
    },
    {
      id: `fillers-${n}`,
      kind: 'fillers' as const,
      script: withF.script,
      scriptedFillers: withF.fillers,
      voice: VOICES[(i + 3) % VOICES.length] ?? 'Joanna',
      rate: 'medium' as const,
      approxSeconds: seconds(withF.script),
    },
    {
      id: `fast-${n}`,
      kind: 'fast_accented' as const,
      script: text,
      scriptedFillers: 0,
      voice: ACCENTED[i] ?? 'Aditi',
      rate: 'x-fast' as const,
      approxSeconds: Math.round(seconds(text) * 0.7),
    },
  ];
});
