/**
 * Application detail (T-918): status, strength parts, the timeline with who acted, linked emails
 * (a classification and a date only, S2), and the one next step web offers for the state. The rule
 * for that step, CO-16 included, is `nextStepOf` in app-client.
 */
import { RefreshControl } from 'react-native';
import {
  ACTOR_LABEL,
  LANE_LABEL,
  OWN_SEND_LABEL,
  REPLIES_TO_INBOX_NOTE,
  STATE_LABEL,
  clampScore,
  loadApplication,
  nextStepOf,
  ownSendLead,
  ownSendOffered,
  stateTone,
  type NextStep,
  type PipelineApplication,
} from '@autopilot/app-client/applications';
import { MOBILE_SCREENS, applicationsDetail } from '@autopilot/contracts';
import { keyOf, useQuery } from '../data';
import { SelfSent } from './SelfSent';
import { OldDataBanner } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { ReceiptSection } from './receipt';
import { Badge, Button, Card, Page, PageHeader, Section, Stack, Text } from '../ui';

export const detailKey = (applicationId: string): string =>
  keyOf(applicationsDetail.id, { params: { applicationId } });

const day = (iso: string): string => iso.slice(0, 10);

/** The screen each next step opens, by its expo-router route id. */
export const NEXT_STEP_SCREEN: Readonly<Record<NextStep['kind'], string>> = {
  review: 'review/[applicationId]',
  copy: 'applications/[applicationId]/copy',
};

const SCREENS: ReadonlySet<string> = new Set(MOBILE_SCREENS);

/**
 * A next step shows only once the phone has its screen (watchdog, T-918): a button never leads to a
 * route the app does not have. T-919 and T-920 add theirs to MOBILE_SCREENS, and the buttons appear.
 */
export function shownNextStep(
  next: NextStep | null,
  screens: ReadonlySet<string> = SCREENS,
): NextStep | null {
  return next !== null && screens.has(NEXT_STEP_SCREEN[next.kind]) ? next : null;
}

export interface ApplicationScreenProps {
  /** Null when the route's id is not a UUID: not found, and the API is never asked. */
  readonly applicationId: string | null;
  readonly onBack: () => void;
  readonly onNextStep: (step: NextStep['kind'], applicationId: string) => void;
  readonly now?: () => number;
}

function NotFound({ onBack }: { readonly onBack: () => void }) {
  return (
    <Page>
      <PageHeader title="Application" onBack={onBack} backLabel="All applications" />
      <StateView
        kind="empty"
        title="Page not found"
        description="That page does not exist or has moved."
      />
    </Page>
  );
}

/** Status, strength, the timeline and the linked emails, as web's detail page shows them. */
function DetailBody({
  app,
  reload,
}: {
  readonly app: PipelineApplication;
  readonly reload: () => void;
}) {
  return (
    <>
      {app.postingUnderReview ? (
        <Card>
          <Badge tone="attention">Under review</Badge>
          <Text accessibilityRole="alert">
            This posting is being checked and cannot be filled or approved right now. Nothing was
            sent to the employer. You can skip or withdraw this application.
          </Text>
        </Card>
      ) : null}
      <Badge tone={stateTone(app.state)}>{STATE_LABEL[app.state]}</Badge>
      <SelfSent app={app} reload={reload} />
      {app.hasReceipt ? <ReceiptSection app={app} reload={reload} /> : null}
      <Section title="Strength">
        {app.strength === null ? (
          <Text>Not scored yet.</Text>
        ) : (
          <Card>
            <Text>{`Overall ${String(clampScore(app.strength))} of 100.`}</Text>
            {app.strengthParts.map((p) => (
              <Text key={p.label}>{`${p.label}: ${String(clampScore(p.score))} of 100`}</Text>
            ))}
          </Card>
        )}
      </Section>
      <Section title="Timeline">
        <Stack gap="2">
          {app.timeline.map((t) => (
            <Text key={t.at + t.label}>{`${day(t.at)} ${t.label} (${ACTOR_LABEL[t.actor]})`}</Text>
          ))}
        </Stack>
      </Section>
      <Section title="Linked emails">
        {app.repliesToInbox ? <Text>{REPLIES_TO_INBOX_NOTE}</Text> : null}
        {app.emails.length === 0 ? (
          <Text>No emails are linked to this application.</Text>
        ) : (
          <Stack gap="2">
            {app.emails.map((e) => (
              <Text key={e.id}>{`${e.kindLabel}, received ${day(e.receivedAt)}`}</Text>
            ))}
          </Stack>
        )}
      </Section>
    </>
  );
}

/** T-759 AC 4: after the runner stopped, the link and the prepared answers, with nothing installed. */
function OwnSend({
  app,
  onOpen,
}: {
  readonly app: PipelineApplication;
  readonly onOpen: () => void;
}) {
  if (!ownSendOffered(app) || !SCREENS.has(NEXT_STEP_SCREEN.copy)) return null;
  return (
    <Card>
      <Stack gap="2">
        <Text>{ownSendLead(app)}</Text>
        <Button variant="secondary" onPress={onOpen}>
          {OWN_SEND_LABEL}
        </Button>
      </Stack>
    </Card>
  );
}

export function ApplicationScreen(props: ApplicationScreenProps) {
  if (props.applicationId === null) return <NotFound onBack={props.onBack} />;
  return <Detail {...props} applicationId={props.applicationId} />;
}

function Detail({
  applicationId,
  onBack,
  onNextStep,
  now = Date.now,
}: ApplicationScreenProps & { readonly applicationId: string }) {
  const q = useQuery(detailKey(applicationId), (call) => loadApplication(call, applicationId));
  const s = q.state;
  const back = { onBack, backLabel: 'All applications' };
  if (s.status === 'loading') return <StateView kind="loading" />;
  if (s.status === 'error') {
    // Web answers an unknown id with its not-found page; the phone says the same, under a way back.
    if (s.reason === 'not_found' && !s.offline) return <NotFound onBack={onBack} />;
    const kind = stateKindFor(s.reason, s.offline);
    if (kind === null) return null;
    return (
      <Page>
        <PageHeader title="Application" {...back} />
        <StateView kind={kind} traceId={s.traceId} onRetry={q.refresh} />
      </Page>
    );
  }
  const app = s.data;
  const next = shownNextStep(nextStepOf(app));
  return (
    <Page refreshControl={<RefreshControl refreshing={q.refreshing} onRefresh={q.refresh} />}>
      {s.old ? <OldDataBanner fetchedAt={s.fetchedAt} now={now()} onRetry={q.refresh} /> : null}
      <PageHeader
        title={`${app.title}, ${app.company}`}
        description={`Profile ${app.profile}. Lane ${app.lane === null ? 'not set' : LANE_LABEL[app.lane]}.`}
        {...back}
        actions={
          next === null ? undefined : (
            <Button
              onPress={() => {
                onNextStep(next.kind, app.id);
              }}
            >
              {next.label}
            </Button>
          )
        }
      />
      <OwnSend
        app={app}
        onOpen={() => {
          onNextStep('copy', app.id);
        }}
      />
      <DetailBody app={app} reload={q.refresh} />
    </Page>
  );
}
