/**
 * The Experience bank on the phone (T-922): web's page as a list of roles with their facts, over the
 * shared rules in `@autopilot/app-client/experience`. Reads go through the cache (`useQuery`) and
 * every change is one write that runs once per tap (`useWrite`), then re-reads the bank.
 */
import { useEffect, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import {
  experienceGet,
  type ExperienceFact,
  type ExperienceItem,
  type FieldIssue,
} from '@autopilot/contracts';
import {
  EXPERIENCE_NOTICE,
  createFact,
  createItem,
  dateRange,
  deleteFact,
  deleteItem,
  experienceFailure,
  loadBank,
  patchFact,
  patchItem,
  toReview,
  type ExperienceBank,
} from '@autopilot/app-client/experience';
import type { Outcome } from '@autopilot/app-client';
import { keyOf, referenceOf, useQuery, useWrite, type WriteState } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import {
  Button,
  Card,
  ConfirmDialog,
  Page,
  PageHeader,
  Section,
  Stack,
  Text,
  useTheme,
} from '../ui';
import { sweepResumeCopies, type ResumeUploadDeps } from '../security/resume-upload';
import { FactRow, FactSheet, type FactActions } from './facts';
import { ImportSection } from './import-section';
import { ItemSheet } from './item-sheet';
import { SourceSheet } from './source-sheet';

export const BANK_KEY = keyOf(experienceGet.id, {});

type Editing =
  | { readonly kind: 'fact'; readonly fact: ExperienceFact | null; readonly itemId: string | null }
  | { readonly kind: 'item'; readonly item: ExperienceItem | null }
  | { readonly kind: 'source'; readonly fact: ExperienceFact };

type Change =
  | {
      readonly op: 'patchFact';
      readonly id: string;
      readonly body: Parameters<typeof patchFact>[2];
    }
  | { readonly op: 'createFact'; readonly itemId: string | null; readonly text: string }
  | { readonly op: 'deleteFact'; readonly id: string }
  | {
      readonly op: 'saveItem';
      readonly id: string | null;
      readonly body: Parameters<typeof createItem>[1];
    }
  | { readonly op: 'deleteItem'; readonly id: string };

const NOTICE: Record<Change['op'], string> = {
  patchFact: 'fact_saved',
  createFact: 'fact_added',
  deleteFact: 'fact_deleted',
  saveItem: 'item_saved',
  deleteItem: 'item_deleted',
};

async function send(call: Parameters<typeof loadBank>[0], c: Change) {
  switch (c.op) {
    case 'patchFact':
      return patchFact(call, c.id, c.body);
    case 'createFact':
      return createFact(call, c.itemId, c.text);
    case 'deleteFact':
      return deleteFact(call, c.id);
    case 'saveItem':
      return c.id === null ? createItem(call, c.body) : patchItem(call, c.id, c.body);
    case 'deleteItem':
      return deleteItem(call, c.id);
  }
}

function failureLine(state: WriteState): string | null {
  if (state.status !== 'failed' || state.unknownOutcome) return null;
  return `${experienceFailure(state.reason)} Reference: ${referenceOf(state.traceId)}`;
}

function useChanges(refresh: () => void) {
  const [notice, setNotice] = useState<string | null>(null);
  const [issues, setIssues] = useState<readonly FieldIssue[]>([]);
  const write = useWrite((call, c: Change) => send(call, c) as Promise<Outcome<unknown>>);
  const apply = async (c: Change): Promise<boolean> => {
    setIssues([]);
    const out = await write.run(c);
    if (out === undefined) return false;
    if (!out.ok) {
      setNotice(null);
      setIssues((out as { issues?: readonly FieldIssue[] }).issues ?? []);
      return false;
    }
    setNotice(EXPERIENCE_NOTICE[NOTICE[c.op]] ?? null);
    refresh();
    return true;
  };
  return { apply, write, notice, issues };
}

function ItemCard({
  item,
  actions,
  onEdit,
  onAddFact,
  onRemove,
}: {
  readonly item: ExperienceItem;
  readonly actions: FactActions;
  readonly onEdit: () => void;
  readonly onAddFact: () => void;
  readonly onRemove: () => void;
}) {
  const range = dateRange(item);
  return (
    <Card>
      <Stack gap="3">
        <Text bold accessibilityRole="header">
          {item.title}
        </Text>
        <Text color="textMuted">
          {[item.employer, range === '' ? null : range].filter(Boolean).join('. ')}
        </Text>
        {item.facts.map((f) => (
          <FactRow key={f.id} fact={f} actions={actions} />
        ))}
        <Button size="sm" variant="secondary" onPress={onAddFact}>
          Add a fact
        </Button>
        <Button size="sm" variant="ghost" onPress={onEdit}>
          Edit
        </Button>
        <Button size="sm" variant="danger" onPress={onRemove}>
          Delete
        </Button>
      </Stack>
    </Card>
  );
}

function useFactActions(
  apply: (c: Change) => Promise<boolean>,
  onEditing: (e: Editing) => void,
): FactActions {
  return {
    toggleVerified: (f) =>
      void apply({ op: 'patchFact', id: f.id, body: { verified: !f.verified } }),
    toggleNever: (f) => void apply({ op: 'patchFact', id: f.id, body: { neverUse: !f.neverUse } }),
    edit: (fact) => {
      onEditing({ kind: 'fact', fact, itemId: fact.itemId });
    },
    source: (fact) => {
      onEditing({ kind: 'source', fact });
    },
    remove: (f) =>
      void confirmDelete(apply, 'Delete this fact?', 'It is removed from your bank for good.', {
        op: 'deleteFact',
        id: f.id,
      }),
  };
}

async function confirmDelete(
  apply: (c: Change) => Promise<boolean>,
  title: string,
  message: string,
  change: Change,
): Promise<void> {
  if (await ConfirmDialog({ title, message, confirmLabel: 'Delete', destructive: true }))
    await apply(change);
}

function Extras({ bank }: { readonly bank: ExperienceBank }) {
  return (
    <>
      {bank.projects.length === 0 ? null : (
        <Section title="Projects">
          {bank.projects.map((p) => (
            <Text key={p.id}>{p.name}</Text>
          ))}
        </Section>
      )}
      {bank.skills.length === 0 ? null : (
        <Section title="Skills">
          <Text>{bank.skills.map((s) => s.name).join(', ')}</Text>
        </Section>
      )}
    </>
  );
}

function OtherFacts({
  facts,
  actions,
  onEditing,
}: {
  readonly facts: readonly ExperienceFact[];
  readonly actions: FactActions;
  readonly onEditing: (e: Editing) => void;
}) {
  return (
    <Section title="Other facts">
      {facts.map((f) => (
        <FactRow key={f.id} fact={f} actions={actions} />
      ))}
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          onEditing({ kind: 'fact', fact: null, itemId: null });
        }}
      >
        Add a fact
      </Button>
    </Section>
  );
}

function Bank({
  bank,
  apply,
  onEditing,
}: {
  readonly bank: ExperienceBank;
  readonly apply: (c: Change) => Promise<boolean>;
  readonly onEditing: (e: Editing) => void;
}) {
  const actions = useFactActions(apply, onEditing);
  const review = toReview(bank.items, bank.otherFacts);
  return (
    <Stack gap="4">
      {review === 0 ? null : (
        <Text accessibilityLiveRegion="polite">
          {`${String(review)} ${review === 1 ? 'fact needs' : 'facts need'} your review.`}
        </Text>
      )}
      <Button
        testID="experience-add-role"
        onPress={() => {
          onEditing({ kind: 'item', item: null });
        }}
      >
        Add a role
      </Button>
      {bank.items.map((item) => (
        <ItemCard
          key={item.id}
          item={item}
          actions={actions}
          onEdit={() => {
            onEditing({ kind: 'item', item });
          }}
          onAddFact={() => {
            onEditing({ kind: 'fact', fact: null, itemId: item.id });
          }}
          onRemove={() =>
            void confirmDelete(apply, 'Delete this role?', 'Its facts are deleted with it.', {
              op: 'deleteItem',
              id: item.id,
            })
          }
        />
      ))}
      <OtherFacts facts={bank.otherFacts} actions={actions} onEditing={onEditing} />
      <Extras bank={bank} />
    </Stack>
  );
}

/** Leftover import copies are deleted whenever this screen opens (T-911 R1a, condition e). */
function useSweepOnOpen(deps: ResumeUploadDeps | undefined) {
  useEffect(() => {
    if (deps !== undefined) void sweepResumeCopies(deps).catch(() => undefined);
  }, [deps]);
}

export function ExperienceScreen({ importDeps }: { readonly importDeps?: ResumeUploadDeps }) {
  useSweepOnOpen(importDeps);
  const { colors } = useTheme();
  const query = useQuery(BANK_KEY, loadBank);
  const changes = useChanges(query.refresh);
  const [editing, setEditing] = useState<Editing | null>(null);
  const { state } = query;
  const close = () => {
    setEditing(null);
  };

  if (state.status === 'loading') return <StateView kind="loading" />;
  if (state.status === 'error') {
    const kind = stateKindFor(state.reason, state.offline);
    return kind === null ? null : (
      <StateView kind={kind} traceId={state.traceId} onRetry={query.refresh} />
    );
  }
  const bank = state.data;
  const empty = bank.items.length === 0 && bank.otherFacts.length === 0;
  const failure = failureLine(changes.write.state);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="experience-ready">
      <ScrollView
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <Page>
          <PageHeader title="Experience" description="Roles, facts and skills Autopilot may use." />
          {state.old ? (
            <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
          ) : null}
          {changes.notice === null ? null : (
            <Text testID="experience-notice" accessibilityLiveRegion="polite">
              {changes.notice}
            </Text>
          )}
          <WriteNote state={changes.write.state} />
          {failure === null ? null : <Text accessibilityLiveRegion="polite">{failure}</Text>}
          {empty ? (
            <StateView
              kind="empty"
              title="Your experience bank is empty"
              description="Add a role and the facts about it. Autopilot only uses facts you verify."
            />
          ) : null}
          {importDeps === undefined ? null : (
            <ImportSection
              deps={importDeps}
              latestImportId={bank.latestImportId}
              onFinished={query.refresh}
            />
          )}
          <Bank bank={bank} apply={changes.apply} onEditing={setEditing} />
        </Page>
      </ScrollView>
      <Sheets editing={editing} changes={changes} onClose={close} />
    </View>
  );
}

function Sheets({
  editing,
  changes,
  onClose,
}: {
  readonly editing: Editing | null;
  readonly changes: ReturnType<typeof useChanges>;
  readonly onClose: () => void;
}) {
  const pending = changes.write.state.status === 'pending';
  if (editing === null) return null;
  if (editing.kind === 'source') return <SourceSheet fact={editing.fact} onClose={onClose} />;
  if (editing.kind === 'fact') {
    const { fact, itemId } = editing;
    return (
      <FactSheet
        key={fact?.id ?? 'new'}
        visible
        fact={fact}
        pending={pending}
        issues={changes.issues}
        onClose={onClose}
        onSave={(text) =>
          void changes
            .apply(
              fact === null
                ? { op: 'createFact', itemId, text }
                : { op: 'patchFact', id: fact.id, body: { text } },
            )
            .then((ok) => {
              if (ok) onClose();
            })
        }
      />
    );
  }
  const { item } = editing;
  return (
    <ItemSheet
      key={item?.id ?? 'new'}
      visible
      item={item}
      pending={pending}
      issues={changes.issues}
      onClose={onClose}
      onSave={(body) =>
        void changes.apply({ op: 'saveItem', id: item?.id ?? null, body }).then((ok) => {
          if (ok) onClose();
        })
      }
    />
  );
}
