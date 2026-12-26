/**
 * One hidden copy-sheet answer (T-920, T-732 §4). This screen never reads the value on its own: it
 * shows the label and a Show button, and the value is read by one call on that tap, behind a
 * step-up. The value lives in this screen's state alone: not in the query cache, a route, storage
 * or a log. It is shown through SensitiveValue (T-911 R5 to R7), so screenshots are blocked while
 * it is on screen and Copy goes to the one clipboard that clears itself, and the screen drops it
 * after two minutes, whenever the app leaves the foreground and whenever the person hides it.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { isApplicationId } from '@autopilot/app-client/applications';
import { failureText } from '@autopilot/app-client/answers';
import {
  COPY_SHEET_COPY as c,
  HIDDEN_NOTE,
  NOT_MANUAL,
  NOT_MANUAL_TEXT,
  REVEAL_CLEAR_MS,
  UUID,
  loadCopySheet,
  revealCopyField,
  showLabel,
} from '@autopilot/app-client/copy-sheet';
import { useQuery, useWrite, type Write } from '../data';
import { SensitiveValue } from '../security/sensitive-value';
import { useStepUp } from '../session/step-up/prompt';
import { WriteNote } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Card, Page, PageHeader, Text } from '../ui';
import { sheetKey } from './CopySheetScreen';

export interface RevealProps {
  readonly applicationId: string | undefined;
  readonly fieldId: string | undefined;
  /** This screen's path, so a step-up prompt opened here is cancelled if the person leaves. */
  readonly path: string;
  readonly onBack: () => void;
}

function NotFound({ onBack }: { readonly onBack: () => void }) {
  return (
    <Page>
      <PageHeader title={c.reveal.title} onBack={onBack} backLabel={c.backToSheet} />
      <StateView
        kind="empty"
        title="Page not found"
        description="That page does not exist or has moved."
      />
    </Page>
  );
}

export function RevealFieldScreen(props: RevealProps) {
  const { applicationId, fieldId } = props;
  if (
    applicationId === undefined ||
    fieldId === undefined ||
    !isApplicationId(applicationId) ||
    !UUID.test(fieldId)
  )
    return <NotFound onBack={props.onBack} />;
  return <Loaded {...props} applicationId={applicationId} fieldId={fieldId} />;
}

/** The value the person asked for, and the one note about it. Both are dropped with the screen. */
function useRevealed(
  applicationId: string,
  fieldId: string,
  path: string,
): {
  readonly value: string | null;
  readonly problem: string | null;
  readonly show: () => void;
  readonly drop: () => void;
  readonly write: Write<undefined, { readonly value: string } | typeof NOT_MANUAL>;
} {
  const stepUp = useStepUp();
  const [value, setValue] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const write = useWrite<undefined, { readonly value: string } | typeof NOT_MANUAL>(
    (call, _args, ctx) =>
      stepUp.perform(
        {
          label: c.reveal.stepUpLabel,
          run: (grant) =>
            revealCopyField(
              grant === undefined ? call : ctx.callWith(grant),
              applicationId,
              fieldId,
            ),
        },
        path,
      ),
  );
  useEffect(() => {
    if (value === null) return undefined;
    const timer = setTimeout(() => {
      setValue(null);
      setProblem(c.reveal.cleared);
    }, REVEAL_CLEAR_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setValue(null);
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [value]);
  const show = () => {
    setProblem(null);
    void write.run(undefined).then((out) => {
      if (out === undefined) return;
      if (!out.ok) {
        // A cancelled or refused step-up says nothing of its own: the prompt already did.
        setProblem(out.reason === 'step_up_required' ? null : failureText(out.reason));
        return;
      }
      if (out.value === NOT_MANUAL) setProblem(NOT_MANUAL_TEXT);
      else setValue(out.value.value);
    });
  };
  const drop = () => {
    setValue(null);
  };
  return { value, problem, show, drop, write };
}

function Loaded({
  applicationId,
  fieldId,
  path,
  onBack,
}: RevealProps & { readonly applicationId: string; readonly fieldId: string }) {
  const q = useQuery(sheetKey(applicationId), (call) => loadCopySheet(call, applicationId));
  const { value, problem, show, drop, write } = useRevealed(applicationId, fieldId, path);
  const s = q.state;
  const back = { onBack, backLabel: c.backToSheet };
  if (s.status === 'loading') return <StateView kind="loading" />;
  if (s.status === 'error') {
    if (s.reason === 'not_found' && !s.offline) return <NotFound onBack={onBack} />;
    const kind = stateKindFor(s.reason, s.offline);
    if (kind === null) return null;
    return (
      <Page>
        <PageHeader title={c.reveal.title} {...back} />
        <StateView kind={kind} traceId={s.traceId} onRetry={q.refresh} />
      </Page>
    );
  }
  if (s.data === NOT_MANUAL)
    return (
      <Page>
        <PageHeader title={c.reveal.title} {...back} />
        <Text>{NOT_MANUAL_TEXT}</Text>
      </Page>
    );
  const row = s.data.rows.find((r) => r.fieldId === fieldId && r.kind === 'hidden');
  if (row === undefined) return <NotFound onBack={onBack} />;
  return (
    <Page>
      <PageHeader title={row.label} {...back} />
      <Card testID="reveal-ready">
        <Text>{HIDDEN_NOTE}</Text>
        {value === null ? (
          <Button pending={write.state.status === 'pending'} onPress={show}>
            {showLabel(row.label)}
          </Button>
        ) : (
          <SensitiveValue
            label={row.label}
            value={value}
            level="S3"
            copyable
            startRevealed
            onHide={drop}
          />
        )}
        {problem === null ? null : <Text accessibilityRole="alert">{problem}</Text>}
        <WriteNote state={write.state} />
      </Card>
    </Page>
  );
}
