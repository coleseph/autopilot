import { useState } from 'react';
import { View } from 'react-native';
import {
  addTitle,
  failureText,
  removeTitle,
  saveTitles,
  searchTitles,
  titleIds,
} from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite } from '../data';
import { WriteNote } from '../shell/notes';
import { Badge, Button, Card, Field, Input, Text, space } from '../ui';

const SEARCH_MAX = 100;

/** Target titles (T-921 D7): the current list with Remove, and a search that runs on submit. */
export function TitlesPanel({
  profile,
  reload,
}: {
  readonly profile: Profile;
  readonly reload: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const write = useWrite((call, ids: string[]) => saveTitles(call, profile.id, ids));
  const archived = profile.archivedAt !== null;
  const change = async (ids: string[]): Promise<void> => {
    const out = await write.run(ids);
    if (out === undefined) return;
    setNotice(out.ok ? 'Titles saved.' : failureText(out.reason));
    reload();
  };
  const chosen = titleIds(profile);
  return (
    <View style={{ gap: space.space2 }}>
      <Text variant="lg" accessibilityRole="header">
        Target titles
      </Text>
      {notice === null ? null : <Text accessibilityLiveRegion="polite">{notice}</Text>}
      <WriteNote state={write.state} />
      <CurrentTitles
        profile={profile}
        busy={write.state.status === 'pending'}
        onRemove={(id) => {
          void change(removeTitle(chosen, id));
        }}
      />
      {archived ? null : (
        <TitleSearch
          chosen={chosen}
          busy={write.state.status === 'pending'}
          onAdd={(id) => {
            void change(addTitle(chosen, id));
          }}
        />
      )}
    </View>
  );
}

function CurrentTitles({
  profile,
  busy,
  onRemove,
}: {
  readonly profile: Profile;
  readonly busy: boolean;
  readonly onRemove: (id: string) => void;
}) {
  const archived = profile.archivedAt !== null;
  return (
    <>
      {profile.titles.length === 0 ? (
        <Text>No target titles yet. Search below to add up to 10.</Text>
      ) : (
        profile.titles.map((t) => (
          <Card key={t.titleId}>
            <Text>{t.title === '' ? 'Unnamed title' : t.title}</Text>
            {archived ? null : (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                accessibilityLabel={`Remove ${t.title}`}
                onPress={() => {
                  onRemove(t.titleId);
                }}
              >
                Remove
              </Button>
            )}
          </Card>
        ))
      )}
    </>
  );
}

function TitleSearch({
  chosen,
  busy,
  onAdd,
}: {
  readonly chosen: readonly string[];
  readonly busy: boolean;
  readonly onAdd: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const [searched, setSearched] = useState('');
  return (
    <>
      <Field label="Search job titles">
        <Input
          value={q}
          onChangeText={setQ}
          maxLength={SEARCH_MAX}
          returnKeyType="search"
          onSubmitEditing={() => {
            setSearched(q.trim());
          }}
        />
      </Field>
      <Button
        variant="secondary"
        onPress={() => {
          setSearched(q.trim());
        }}
      >
        Search
      </Button>
      {searched === '' ? null : <Results q={searched} chosen={chosen} busy={busy} onAdd={onAdd} />}
    </>
  );
}

function Results({
  q,
  chosen,
  busy,
  onAdd,
}: {
  readonly q: string;
  readonly chosen: readonly string[];
  readonly busy: boolean;
  readonly onAdd: (id: string) => void;
}) {
  const query = useQuery(keyOf('catalog.titlesSearch', { q }), (call) => searchTitles(call, q));
  const { state } = query;
  if (state.status === 'loading') return <Text>Searching…</Text>;
  if (state.status === 'error') return <Text role="alert">{failureText(state.reason)}</Text>;
  const { hits, attributions } = state.data;
  if (hits.length === 0)
    return <Text accessibilityLiveRegion="polite">No titles matched that search.</Text>;
  return (
    <View style={{ gap: space.space2 }}>
      {hits.map((h) => (
        <Card key={h.id}>
          <Text>
            {h.title} ({h.familyName})
          </Text>
          {chosen.includes(h.id) ? (
            <Badge>Added</Badge>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              accessibilityLabel={`Add ${h.title}`}
              onPress={() => {
                onAdd(h.id);
              }}
            >
              Add
            </Button>
          )}
        </Card>
      ))}
      {attributions.map((a) => (
        <Text key={a.tag} variant="sm">
          {a.text} {a.licence}
        </Text>
      ))}
    </View>
  );
}
