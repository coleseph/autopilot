import { Linking } from 'react-native';
import { BRIEF_TEXT, gapText } from '@autopilot/app-client/interviews';
import type { PrepPack } from '@autopilot/contracts';
import { Button, Stack, Text } from '../ui';

export function Questions({
  pack,
  onStory,
}: {
  readonly pack: PrepPack;
  readonly onStory: () => void;
}) {
  const title = new Map(pack.stories.map((s) => [s.id, s.title]));
  if (pack.questions.length === 0) return <Text>No questions yet.</Text>;
  return (
    <Stack gap="3">
      {pack.questions.map((q, i) => (
        <Stack key={q.id} gap="2">
          <Text bold>{`${String(i + 1)}. ${q.text}`}</Text>
          {q.storyIds.length === 0 ? (
            <Text color="textMuted">No story answers this yet.</Text>
          ) : (
            <>
              <Text color="textMuted">
                {`Stories to use: ${q.storyIds.map((id) => title.get(id) ?? 'a story').join(', ')}`}
              </Text>
              <Button variant="ghost" onPress={onStory}>
                See your stories
              </Button>
            </>
          )}
        </Stack>
      ))}
    </Stack>
  );
}

export function Gaps({ pack }: { readonly pack: PrepPack }) {
  const q = new Map(pack.questions.map((x) => [x.id, x.text]));
  const s = new Map(pack.stories.map((x) => [x.id, x.title]));
  if (pack.gaps.length === 0) return <Text>No gaps found.</Text>;
  return (
    <Stack gap="2">
      {pack.gaps.map((g, i) => (
        <Text key={i}>
          {gapText(
            g,
            (id) => q.get(id),
            (id) => s.get(id),
          )}
        </Text>
      ))}
    </Stack>
  );
}

export function Asks({ pack }: { readonly pack: PrepPack }) {
  if (pack.asks.length === 0) return <Text>No questions yet.</Text>;
  return (
    <Stack gap="2">
      {pack.asks.map((a) => (
        <Text key={a.key}>{a.text}</Text>
      ))}
    </Stack>
  );
}

/** Opens a source in the system browser, https only: the contract already refuses any other scheme. */
const openable = (url: string | null): url is string => url !== null && url.startsWith('https://');

export function Company({ pack }: { readonly pack: PrepPack }) {
  const b = pack.brief;
  if (b.status !== 'ready')
    return (
      <Text>{b.status === null ? 'No company brief yet.' : (BRIEF_TEXT[b.status] ?? '')}</Text>
    );
  const number = new Map(b.sources.map((s, i) => [s.id, i + 1]));
  return (
    <Stack gap="3">
      <Text color="textMuted">
        From the postings and company record we hold. Each line names its sources.
      </Text>
      {b.claims.map((c) => (
        <Text key={c.text}>
          {`${c.text} ${c.sourceIds.map((id) => `[${String(number.get(id) ?? '?')}]`).join(' ')}`}
        </Text>
      ))}
      <Text variant="lg" bold accessibilityRole="header">
        Sources
      </Text>
      {b.sources.map((s, i) => {
        const name = s.title ?? s.url ?? (s.kind === 'company' ? 'Company record' : 'Job posting');
        return openable(s.url) ? (
          <Button
            key={s.id}
            variant="secondary"
            accessibilityLabel={`${name}, opens in your browser`}
            onPress={() => void Linking.openURL(s.url ?? '')}
          >
            {`[${String(i + 1)}] ${name}`}
          </Button>
        ) : (
          <Text key={s.id}>{`[${String(i + 1)}] ${name}`}</Text>
        );
      })}
    </Stack>
  );
}
