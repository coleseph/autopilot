/**
 * Review an application on the phone (T-919): the posting's requirements, the tailored resume with
 * the facts behind every line, the cover letter and its one-time approval, every answer with its
 * source, and the decisions. The rules are web's, from `@autopilot/app-client/review`. Approve names
 * the draft version on screen (AC 1). Nothing here submits to an employer (AC 3): approving makes it
 * ready on the computer, as web's phone-width note says.
 */
import { RefreshControl } from 'react-native';
import type { Call } from '@autopilot/app-client';
import {
  HANDOFF_PHONE,
  PLACEMENT_REASONS_HEADING,
  REVIEW_DONE_TEXT,
  approveCoverTemplate,
  approveReview,
  buildReviewView,
  loadReview,
  skipReview,
  type ReviewData,
  type ReviewView,
} from '@autopilot/app-client/review';
import { applicationsReview } from '@autopilot/contracts';
import { keyOf, useQuery } from '../data';
import { OldDataBanner } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Card, Page, PageHeader, Section, Stack, Text } from '../ui';
import { APPROVED_NOTE, FIRST_COVER_NOTE } from './copy';
import { useDecision } from './decision';
import { Bullet } from './edit';
import { Answers, DecisionStatus, Requirements, SourceFacts } from './parts';

export const reviewKey = (applicationId: string): string =>
  keyOf(applicationsReview.id, { params: { applicationId } });

export interface ReviewScreenProps {
  /** Null when the route's id is not a UUID: not found, and the API is never asked. */
  readonly applicationId: string | null;
  readonly onBack: () => void;
  readonly now?: () => number;
}

const BACK = 'Application';

function NotFound({ onBack }: { readonly onBack: () => void }) {
  return (
    <Page>
      <PageHeader title="Review application" onBack={onBack} backLabel={BACK} />
      <StateView
        kind="empty"
        title="Page not found"
        description="That page does not exist or has moved."
      />
    </Page>
  );
}

function Resume({
  view,
  data,
  reload,
}: {
  readonly view: ReviewView;
  readonly data: ReviewData;
  readonly reload: () => void;
}) {
  const line = { data, draftVersion: view.draftVersion, reload };
  return (
    <Section
      title="Your tailored resume"
      description='Tap "Source facts" under any line to see what backs it.'
    >
      {view.summary === null ? null : <Bullet bullet={view.summary} {...line} />}
      {view.sections.map((s) => (
        <Card key={s.heading + s.period}>
          <Text bold accessibilityRole="header">
            {s.heading}
          </Text>
          <Text color="textMuted">{s.period}</Text>
          <Stack>
            {s.bullets.map((b) => (
              <Bullet key={b.path} bullet={b} {...line} />
            ))}
          </Stack>
        </Card>
      ))}
      {view.skills.length > 0 ? <Text>{`Skills: ${view.skills.join(', ')}`}</Text> : null}
    </Section>
  );
}

const sendCover = (call: Call, id: string) => approveCoverTemplate(call, id);

/** Why the application is with the person and was not sent for them (T-956). */
function PlacementReasons({ view }: { view: ReviewView }) {
  if (view.placementReasons.length === 0) return null;
  return (
    <Section title={PLACEMENT_REASONS_HEADING}>
      {view.placementReasons.map((line) => (
        <Text key={line}>{line}</Text>
      ))}
    </Section>
  );
}

function CoverLetter({ view, reload }: { readonly view: ReviewView; readonly reload: () => void }) {
  const cover = useDecision(sendCover, REVIEW_DONE_TEXT.approveCover, reload);
  const letter = view.coverLetter;
  if (letter === null) return null;
  return (
    <Section title="Cover letter">
      <Text>{letter.text}</Text>
      <SourceFacts sources={letter.sources} />
      {letter.firstApprovalPending ? (
        <Stack gap="2">
          <Text>{FIRST_COVER_NOTE}</Text>
          <Button
            variant="secondary"
            pending={cover.state.status === 'pending'}
            onPress={() => void cover.run(view.applicationId)}
          >
            Approve this cover letter
          </Button>
        </Stack>
      ) : (
        <Text accessibilityLiveRegion="polite">{REVIEW_DONE_TEXT.approveCover}</Text>
      )}
      <DecisionStatus state={cover.state} note={cover.note} />
    </Section>
  );
}

type ApproveArgs = { readonly id: string; readonly draftVersion: number };
const sendApprove = (call: Call, a: ApproveArgs, key: string) =>
  approveReview(call, a.id, a.draftVersion, key);
const sendSkip = (call: Call, id: string, key: string) => skipReview(call, id, 'skip_other', key);

function Decide({ view, reload }: { readonly view: ReviewView; readonly reload: () => void }) {
  const approve = useDecision(sendApprove, REVIEW_DONE_TEXT.approve, reload);
  const skip = useDecision(sendSkip, REVIEW_DONE_TEXT.skip, reload);
  return (
    <Section title="Decide">
      {view.approved ? (
        <Stack gap="2">
          <Text accessibilityLiveRegion="polite">{APPROVED_NOTE}</Text>
          <Text>{HANDOFF_PHONE}</Text>
        </Stack>
      ) : (
        <Stack gap="2">
          {view.approveBlocker === null ? null : <Text>{view.approveBlocker}</Text>}
          <Button
            disabled={!view.canApprove}
            pending={approve.state.status === 'pending'}
            onPress={() =>
              void approve.run({ id: view.applicationId, draftVersion: view.draftVersion })
            }
          >
            Approve
          </Button>
        </Stack>
      )}
      <DecisionStatus state={approve.state} note={approve.note} />
      <Button
        variant="secondary"
        pending={skip.state.status === 'pending'}
        onPress={() => void skip.run(view.applicationId)}
      >
        Skip
      </Button>
      <DecisionStatus state={skip.state} note={skip.note} />
    </Section>
  );
}

export function ReviewScreen(props: ReviewScreenProps) {
  if (props.applicationId === null) return <NotFound onBack={props.onBack} />;
  return <Review {...props} applicationId={props.applicationId} />;
}

function Review({
  applicationId,
  onBack,
  now = Date.now,
}: ReviewScreenProps & { readonly applicationId: string }) {
  const q = useQuery(reviewKey(applicationId), (call) => loadReview(call, applicationId));
  const s = q.state;
  if (s.status === 'loading') return <StateView kind="loading" />;
  if (s.status === 'error') {
    if (s.reason === 'not_found' && !s.offline) return <NotFound onBack={onBack} />;
    const kind = stateKindFor(s.reason, s.offline);
    if (kind === null) return null;
    return (
      <Page>
        <PageHeader title="Review application" onBack={onBack} backLabel={BACK} />
        <StateView kind={kind} traceId={s.traceId} onRetry={q.refresh} />
      </Page>
    );
  }
  const view = buildReviewView(s.data);
  return (
    <Page refreshControl={<RefreshControl refreshing={q.refreshing} onRefresh={q.refresh} />}>
      {s.old ? <OldDataBanner fetchedAt={s.fetchedAt} now={now()} onRetry={q.refresh} /> : null}
      <PageHeader title={view.heading} onBack={onBack} backLabel={BACK} />
      <PlacementReasons view={view} />
      <Requirements view={view} />
      <Resume view={view} data={s.data} reload={q.refresh} />
      <CoverLetter view={view} reload={q.refresh} />
      <Answers view={view} />
      <Decide view={view} reload={q.refresh} />
    </Page>
  );
}
