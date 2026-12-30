/**
 * The voice profile on the phone (T-923): how drafts should sound. Writing samples are analysed on
 * the server for style and the text is not kept (so the box is emptied once they are sent), and a
 * list of phrases Autopilot must never use. Both boxes are `AnswerInput`s: the keyboard learns
 * nothing from them. Writes run once per tap (`useWrite`).
 */
import { useState } from 'react';
import {
  FORMALITY_LABEL,
  NOTICE_TEXT,
  deleteSamples,
  loadVoice,
  parsePhrases,
  parseSamples,
  saveBannedPhrases,
  saveSamples,
  type VoiceProfileOut,
} from '@autopilot/app-client/answers';
import { keyOf, useQuery, useWrite } from '../data';
import { Button, Card, ConfirmDialog, Field, Section, Stack, Text } from '../ui';
import { AnswerInput } from './answer-input';
import { SectionFrame, type AnswersSection } from './common';

export const VOICE_KEY = keyOf('voice.profile');

type Change =
  | { readonly op: 'banned'; readonly phrases: readonly string[] }
  | { readonly op: 'samples'; readonly samples: readonly string[] }
  | { readonly op: 'remove' };

const NOTICE: Record<Change['op'], string> = {
  banned: 'banned_saved',
  samples: 'samples_saved',
  remove: 'samples_deleted',
};

const SAMPLES_HINT =
  'Paste one to five samples of your own writing, at least 50 characters each. Separate samples with a line containing only ---. The text is analysed and not kept. Analysing needs AI turned on in your settings.';

function Style({ v, onRemove }: { readonly v: VoiceProfileOut; readonly onRemove: () => void }) {
  const s = v.styleFeatures;
  if (s === null) return <Text>No writing style saved. Drafts use a neutral, plain tone.</Text>;
  return (
    <Stack gap="2">
      <Text>
        {`From ${String(s.sampleCount)} ${s.sampleCount === 1 ? 'sample' : 'samples'} (${String(s.wordCount)} words)${s.reliable ? '' : ', which is a small sample, so drafts lean on a neutral tone'}.`}
      </Text>
      <Text>{`Tone: ${FORMALITY_LABEL[s.formality]}`}</Text>
      <Text>{`Average sentence: ${String(Math.round(s.avgSentenceWords))} words`}</Text>
      <Text>{`Contractions: ${s.contractionsPer100.toFixed(1)} per 100 words`}</Text>
      <Text>{`Uses em dashes: ${s.usesEmDash ? 'yes' : 'no'}`}</Text>
      <Button variant="danger" size="sm" onPress={onRemove}>
        Remove my writing style
      </Button>
    </Stack>
  );
}

function SamplesBox({
  pending,
  onAnalyse,
}: {
  readonly pending: boolean;
  readonly onAnalyse: (samples: readonly string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  return (
    <Stack gap="2">
      <Field label="Writing samples" hint={SAMPLES_HINT} error={error}>
        <AnswerInput value={text} onChangeText={setText} multiline maxLength={101_000} />
      </Field>
      <Button
        pending={pending}
        disabled={text.trim() === ''}
        onPress={() => {
          const parsed = parseSamples(text);
          if (!parsed.ok) {
            setError('Give one to five samples of 50 to 20,000 characters, split by ---.');
            return;
          }
          setError(undefined);
          void onAnalyse(parsed.samples).then((ok) => {
            // The text is not kept on the server, so it is not kept here once it was sent.
            if (ok) setText('');
          });
        }}
      >
        Analyse my samples
      </Button>
    </Stack>
  );
}

function BannedBox({
  profile,
  pending,
  onSave,
}: {
  readonly profile: VoiceProfileOut;
  readonly pending: boolean;
  readonly onSave: (phrases: readonly string[]) => void;
}) {
  const [text, setText] = useState(profile.userBannedPhrases.join('\n'));
  return (
    <Stack gap="2">
      <Field label="Phrases to never use" hint="One phrase per line.">
        <AnswerInput value={text} onChangeText={setText} multiline maxLength={40_000} />
      </Field>
      <Button
        pending={pending}
        onPress={() => {
          onSave(parsePhrases(text));
        }}
      >
        Save phrases
      </Button>
      <Card>
        <Text bold>Always avoided</Text>
        <Text>
          {`Autopilot already avoids these cliches: ${profile.globalBannedPhrases.length === 0 ? 'none listed.' : profile.globalBannedPhrases.join(', ')}`}
        </Text>
      </Card>
    </Stack>
  );
}

function useVoice() {
  const query = useQuery(VOICE_KEY, loadVoice);
  const [notice, setNotice] = useState<string | null>(null);
  const write = useWrite((call, c: Change) => {
    if (c.op === 'banned') return saveBannedPhrases(call, c.phrases);
    if (c.op === 'samples') return saveSamples(call, c.samples);
    return deleteSamples(call);
  });
  const apply = async (c: Change): Promise<boolean> => {
    const out = await write.run(c);
    if (out?.ok !== true) return false;
    setNotice(NOTICE_TEXT[NOTICE[c.op]] ?? null);
    query.refresh();
    return true;
  };
  return { query, notice, write, apply };
}

function confirmRemove(apply: (c: Change) => Promise<boolean>): void {
  void ConfirmDialog({
    title: 'Remove your writing style?',
    message: 'Drafts go back to a neutral, plain tone.',
    confirmLabel: 'Remove',
    destructive: true,
  }).then((yes) => (yes ? apply({ op: 'remove' }) : undefined));
}

export function VoiceScreen({
  onSelectSection,
}: {
  readonly onSelectSection: (s: AnswersSection) => void;
}) {
  const v = useVoice();
  const pending = v.write.state.status === 'pending';
  return (
    <SectionFrame
      query={v.query}
      testID="voice-ready"
      title="Voice"
      description="How drafts should sound. Writing samples are optional; they are analysed for style and the text is not kept. You can also list phrases Autopilot must never use for you."
      section="voice"
      onSelectSection={onSelectSection}
      notice={v.notice}
      write={v.write.state}
    >
      {(profile) => (
        <Stack gap="4">
          <Section title="Your writing style">
            <Style
              v={profile}
              onRemove={() => {
                confirmRemove(v.apply);
              }}
            />
            <SamplesBox
              pending={pending}
              onAnalyse={(samples) => v.apply({ op: 'samples', samples })}
            />
          </Section>
          <Section title="Phrases to never use">
            <BannedBox
              key={profile.userBannedPhrases.join('\n')}
              profile={profile}
              pending={pending}
              onSave={(phrases) => void v.apply({ op: 'banned', phrases })}
            />
          </Section>
        </Stack>
      )}
    </SectionFrame>
  );
}
