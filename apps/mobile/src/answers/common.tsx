/** What the three answers screens share: the section tabs, the page frame and the write line. */
import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { failureText } from '@autopilot/app-client/answers';
import { referenceOf, type Query, type QueryState, type WriteState } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { LinkTabs, Page, PageHeader, Text, useTheme } from '../ui';

export type AnswersSection = 'answers' | 'self-id' | 'voice';

const TABS = [
  { id: 'answers', label: 'Answers' },
  { id: 'self-id', label: 'Self-ID' },
  { id: 'voice', label: 'Voice' },
] as const;

export function AnswersTabs({
  value,
  onSelect,
}: {
  readonly value: AnswersSection;
  readonly onSelect: (section: AnswersSection) => void;
}) {
  return (
    <LinkTabs
      label="Answers sections"
      tabs={TABS}
      value={value}
      onSelect={(id) => {
        const next = TABS.find((t) => t.id === id);
        if (next !== undefined) onSelect(next.id);
      }}
    />
  );
}

/** A failed write as one line: the fixed words for its reason and the reference to quote. */
export function failureLine(state: WriteState): string | null {
  if (state.status !== 'failed' || state.unknownOutcome) return null;
  return `${failureText(state.reason)} Reference: ${referenceOf(state.traceId)}`;
}

type ReadyState<T> = Extract<QueryState<T>, { status: 'ready' }>;

/** The frame of a section: loading and error states, the old-data banner, the title and tabs. */
export function SectionFrame<T>({
  query,
  testID,
  title,
  description,
  section,
  onSelectSection,
  notice,
  write,
  children,
}: {
  readonly query: Query<T>;
  readonly testID: string;
  readonly title: string;
  readonly description: string;
  readonly section: AnswersSection;
  readonly onSelectSection: (s: AnswersSection) => void;
  readonly notice: string | null;
  readonly write: WriteState;
  readonly children: (data: T, state: ReadyState<T>) => ReactNode;
}) {
  const { colors } = useTheme();
  const { state } = query;
  if (state.status === 'loading') return <StateView kind="loading" />;
  if (state.status === 'error') {
    const kind = stateKindFor(state.reason, state.offline);
    return kind === null ? null : (
      <StateView kind={kind} traceId={state.traceId} onRetry={query.refresh} />
    );
  }
  const failure = failureLine(write);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID={testID}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <Page>
          <PageHeader title={title} description={description} />
          <AnswersTabs value={section} onSelect={onSelectSection} />
          {state.old ? (
            <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
          ) : null}
          {notice === null ? null : (
            <Text testID={`${testID}-notice`} accessibilityLiveRegion="polite">
              {notice}
            </Text>
          )}
          <WriteNote state={write} />
          {failure === null ? null : <Text accessibilityLiveRegion="polite">{failure}</Text>}
          {children(state.data, state)}
        </Page>
      </ScrollView>
    </View>
  );
}
