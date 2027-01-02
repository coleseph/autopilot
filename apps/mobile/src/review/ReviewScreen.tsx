/**
 * Review an application on the phone (T-919): the posting's requirements, the tailored resume with
 * the facts behind every line, the cover letter and its one-time approval, every answer with its
 * source, and the decisions. The rules are web's, from `@autopilot/app-client/review`. Approve names
 * the draft version on screen (AC 1). Nothing here submits to another system (AC 3): approving makes
 * it ready on the computer, as web's phone-width note says. A job an employer wrote in the app is sent
 * from here with one press (T-969).
 */
import { useState } from 'react';
import { RefreshControl } from 'react-native';
import type { Call } from '@autopilot/app-client';
import {
  EMPLOYER_CONFIRM_LABEL,
  HANDOFF_PHONE,
  PLACEMENT_REASONS_HEADING,
  FIRST_COVER_NOTE,
  NO_COVER_PLACE_NOTE,
  REVIEW_DONE_TEXT,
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
import { APPROVED_NOTE } from './copy';
import { useDecision } from './decision';
import { Bullet } from './edit';
import { Answers, DecisionStatus, EmployerConfirm, Requirements, SourceFacts } from './parts';
import { SendInApp } from './in-app-send';
import { useSendOnPhone } from './send';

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

function CoverLetter({ view }: { readonly view: ReviewView }) {
  const letter = view.coverLetter;
  if (letter === null)
    return view.noCoverPlace ? (
      <Section title="Cover letter">
        <Text>{NO_COVER_PLACE_NOTE}</Text>
      </Section>
    ) : null;
  return (
    <Section title="Cover letter">
      <Text>{letter.text}</Text>
      <SourceFacts sources={letter.sources} />
      {letter.firstApprovalPending ? (
        <Text>{FIRST_COVER_NOTE}</Text>
      ) : (
        <Text accessibilityLiveRegion="polite">{REVIEW_DONE_TEXT.approveCover}</Text>
      )}
    </Section>
  );
}

type ApproveArgs = {
  readonly id: string;
  readonly draftVersion: number;
  readonly withCover: boolean;
  readonly confirmEmployer: boolean;
};
const sendApprove = (call: Call, a: ApproveArgs, key: string) =>
  approveReview(call, a.id, a.draftVersion, key, a.withCover, a.confirmEmployer);
const sendSkip = (call: Call, id: string, key: string) => skipReview(call, id, 'skip_other', key);

type DecideProps = {
  readonly view: ReviewView;
  readonly reload: () => void;
  /** The person pressed Send here (T-1011): it is being sent, so no hand-off to a computer. */
  readonly pressed: boolean;
};

/** Approve, for a job on another system: a phone never submits there (T-732). */
function ApproveOutside({ view, reload, pressed }: DecideProps) {
  const approve = useDecision(sendApprove, REVIEW_DONE_TEXT.approve, reload);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <>
      {pressed ? null : view.approved ? (
        <Stack gap="2">
          <Text accessibilityLiveRegion="polite">{APPROVED_NOTE}</Text>
          <Text>{HANDOFF_PHONE}</Text>
        </Stack>
      ) : (
        <Stack gap="2">
          {view.approveBlocker === null ? null : <Text>{view.approveBlocker}</Text>}
          <EmployerConfirm
            warning={view.employerWarning}
            label={EMPLOYER_CONFIRM_LABEL}
            checked={confirmed}
            onChange={setConfirmed}
          />
          <Button
            disabled={!view.canApprove || (view.employerWarning !== null && !confirmed)}
            pending={approve.state.status === 'pending'}
            onPress={() =>
              void approve.run({
                id: view.applicationId,
                draftVersion: view.draftVersion,
                withCover: view.coverLetter?.firstApprovalPending === true,
                confirmEmployer: view.employerWarning !== null && confirmed,
              })
            }
          >
            Approve
          </Button>
        </Stack>
      )}
      <DecisionStatus state={approve.state} note={approve.note} />
    </>
  );
}

function Skip({ view, reload }: Omit<DecideProps, 'pressed'>) {
  const skip = useDecision(sendSkip, REVIEW_DONE_TEXT.skip, reload);
  return (
    <>
      <Button
        variant="secondary"
        pending={skip.state.status === 'pending'}
        onPress={() => void skip.run(view.applicationId)}
      >
        Skip
      </Button>
      <DecisionStatus state={skip.state} note={skip.note} />
    </>
  );
}

function Decide({ view, reload, pressed }: DecideProps) {
  const { send } = view;
  return (
    <Section title="Decide">
      {send === null ? (
        <ApproveOutside view={view} reload={reload} pressed={pressed} />
      ) : (
        <SendInApp view={view} send={send} reload={reload} />
      )}
      {send === null || send.waiting ? <Skip view={view} reload={reload} /> : null}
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
  const send = useSendOnPhone(
    applicationId,
    s.status === 'ready' ? buildReviewView(s.data) : null,
    q.refresh,
  );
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
      <CoverLetter view={view} />
      <Answers view={view} />
      {send.section}
      <Decide view={view} reload={q.refresh} pressed={send.pressed} />
    </Page>
  );
}
