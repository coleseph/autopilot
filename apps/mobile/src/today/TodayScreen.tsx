/**
 * Today (T-916): what needs you, what is ready, what is waiting, and this week's insight. The three
 * reads load on their own, so one slow list never blocks the others. Every rule and every word comes
 * from `packages/app-client`; this file only lays it out.
 */
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { loadInsights } from '@autopilot/app-client/insights';
import { mobileHref } from '@autopilot/app-client/nav';
import { loadNeedsYou, type NeedsYouItem } from '@autopilot/app-client/needs-you';
import { TODAY_COPY, buildToday, loadTodayApplications } from '@autopilot/app-client/today';
import { keyOf, useQuery, type Query } from '../data';
import { EmptyState, Page, PageHeader, Section, Stack, Text } from '../ui';
import { Async } from './Async';
import { InsightSlot } from './InsightSlot';
import { NeedsYouCard } from './NeedsYouList';
import { QueueSections } from './QueueSections';

export interface TodayRoutes {
  /** Opens a web-style path (`/review/<id>`, `/applications/<id>`) in the app's own routes. */
  readonly open: (href: string) => void;
}

const NEEDS_YOU_EMPTY = {
  title: 'Nothing needs you right now',
  description: 'When an application needs an answer from you, it appears here.',
};

function NeedsYouSection({
  query,
  open,
  onResolved,
}: {
  readonly query: Query<readonly NeedsYouItem[]>;
  readonly open: (href: string) => void;
  readonly onResolved: (message: string) => void;
}) {
  return (
    <Section title={TODAY_COPY.needsYou.heading}>
      <Async
        query={query}
        loadingLabel={TODAY_COPY.needsYou.loading}
        errorTitle={TODAY_COPY.needsYou.failed}
      >
        {(items) => (
          // `today-ready` is the marker the screenshot runner and the Maestro flows wait for.
          <View testID="today-ready">
            {items.length === 0 ? (
              <EmptyState {...NEEDS_YOU_EMPTY} />
            ) : (
              <Stack>
                {items.map((item) => (
                  <NeedsYouCard
                    key={item.id}
                    item={item}
                    onOpenSelfId={() => {
                      open(mobileHref('answers'));
                    }}
                    onResolved={onResolved}
                  />
                ))}
              </Stack>
            )}
          </View>
        )}
      </Async>
    </Section>
  );
}

/** The three reads Today makes, each on its own, and one refresh for all of them. */
function useTodayReads() {
  const needs = useQuery(keyOf('needsYou.list'), loadNeedsYou);
  const apps = useQuery(keyOf('applications.list'), loadTodayApplications);
  const insights = useQuery(keyOf('insights.list'), loadInsights);
  const refreshing = needs.refreshing || apps.refreshing || insights.refreshing;
  const refreshAll = () => {
    needs.refresh();
    apps.refresh();
    insights.refresh();
  };
  return { needs, apps, insights, refreshing, refreshAll };
}

export function TodayScreen({
  open,
  now = () => new Date(),
}: TodayRoutes & { readonly now?: () => Date }) {
  const { needs, apps, insights, refreshing, refreshAll } = useTodayReads();
  const [notice, setNotice] = useState<string | undefined>(undefined);
  return (
    <Page refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refreshAll} />}>
      <PageHeader title={TODAY_COPY.title} description={TODAY_COPY.description} />
      {notice === undefined ? null : (
        <Text testID="today-notice" accessibilityLiveRegion="polite" accessibilityRole="alert">
          {notice}
        </Text>
      )}
      <NeedsYouSection
        query={needs}
        open={open}
        onResolved={(message) => {
          setNotice(message);
          // The answer changed this application, so the queue and the lists are read again.
          refreshAll();
        }}
      />
      <Async
        query={apps}
        loadingLabel={TODAY_COPY.queuesLoading}
        errorTitle={TODAY_COPY.queueUnavailable.title}
      >
        {(list) => (
          <QueueSections
            view={buildToday(list, now())}
            onOpen={open}
            onSeeAll={() => {
              open(mobileHref('applications'));
            }}
          />
        )}
      </Async>
      <Async
        query={insights}
        loadingLabel={TODAY_COPY.insight.loading}
        errorTitle={TODAY_COPY.insight.failedTitle}
      >
        {(data) => (
          <InsightSlot
            data={data}
            onOpen={() => {
              open(mobileHref('insights'));
            }}
          />
        )}
      </Async>
    </Page>
  );
}
