/**
 * The Manual-lane copy sheet (T-920, T-732 §6): the posting link and each prepared answer with a
 * Copy button, for a person who sends the application on the employer's site themselves. The sheet
 * never carries an S3 value: a hidden answer is a label and a Show button that opens its own screen,
 * where the value is read once on a tap, behind a step-up. Every copy goes through the app's one
 * clipboard, which clears it after two minutes. The posting opens in the system browser, never
 * inside the app.
 */
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { applicationsCopySheet } from '@autopilot/contracts';
import { isApplicationId } from '@autopilot/app-client/applications';
import {
  COPY_SHEET_COPY as c,
  HIDDEN_NOTE,
  NOT_MANUAL,
  NOT_MANUAL_TEXT,
  copyLabel,
  loadCopySheet,
  safePostingUrl,
  showLabel,
  summary,
  type CopySheetView,
  type SheetRow,
} from '@autopilot/app-client/copy-sheet';
import { keyOf, useQuery } from '../data';
import { sensitiveClipboard } from '../security/clipboard';
import { OldDataBanner } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Card, Page, PageHeader, Section, Stack, Text } from '../ui';

export const sheetKey = (applicationId: string): string =>
  keyOf(applicationsCopySheet.id, { params: { applicationId } });

export interface CopySheetProps {
  /** The route's id as given; one that is not a UUID is answered as not found and never sent. */
  readonly applicationId: string | undefined;
  readonly onBack: () => void;
  readonly onOpenField: (fieldId: string) => void;
  readonly onOpenToday: () => void;
  /** Opens a link in the system browser. */
  readonly openUrl: (url: string) => void;
  readonly now?: () => number;
}

function CopyRow({
  fieldId,
  label,
  value,
}: {
  readonly fieldId: string;
  readonly label: string;
  readonly value: string;
}) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <>
      <Text>{value}</Text>
      <Button
        testID={`copy-${fieldId}`}
        variant="secondary"
        size="sm"
        onPress={() => {
          void sensitiveClipboard()
            .copy(value)
            .then((ok) => {
              setNote(ok ? c.copied : c.copyFailed);
            })
            .catch(() => {
              setNote(c.copyFailed);
            });
        }}
      >
        {copyLabel(label)}
      </Button>
      {note === null ? null : (
        <Text testID="copy-notice" accessibilityLiveRegion="polite">
          {note}
        </Text>
      )}
    </>
  );
}

function RowCard({
  row,
  onOpenField,
  onOpenToday,
}: {
  readonly row: SheetRow;
  readonly onOpenField: (fieldId: string) => void;
  readonly onOpenToday: () => void;
}) {
  return (
    <Card>
      <Text variant="lg" bold accessibilityRole="header">
        {row.label}
      </Text>
      {row.kind === 'text' ? (
        <CopyRow fieldId={row.fieldId} label={row.label} value={row.value} />
      ) : row.kind === 'hidden' ? (
        <>
          <Text>{HIDDEN_NOTE}</Text>
          <Button
            variant="secondary"
            size="sm"
            onPress={() => {
              onOpenField(row.fieldId);
            }}
          >
            {showLabel(row.label)}
          </Button>
        </>
      ) : row.kind === 'file' ? (
        <Text>{c.upload(row.name)}</Text>
      ) : (
        <>
          <Text>{c.needsYou}</Text>
          <Button variant="secondary" size="sm" onPress={onOpenToday}>
            {c.answerOnToday}
          </Button>
        </>
      )}
    </Card>
  );
}

function Sheet({
  sheet,
  onOpenField,
  onOpenToday,
  openUrl,
}: Pick<CopySheetProps, 'onOpenField' | 'onOpenToday' | 'openUrl'> & {
  readonly sheet: CopySheetView;
}) {
  const posting = safePostingUrl(sheet.postingUrl);
  return (
    <View testID="copysheet-ready">
      <Section title={`${sheet.title}, ${sheet.company}`}>
        {posting === null ? (
          <Text>{c.noPosting}</Text>
        ) : (
          <>
            <Button
              onPress={() => {
                openUrl(posting);
              }}
            >
              {c.openPosting}
            </Button>
            <Text>{c.postingNote}</Text>
          </>
        )}
      </Section>
      <Text>{summary(sheet.rows)}</Text>
      <Stack gap="3">
        {sheet.rows.map((r) => (
          <RowCard key={r.fieldId} row={r} onOpenField={onOpenField} onOpenToday={onOpenToday} />
        ))}
      </Stack>
      <Text>{c.afterSending}</Text>
    </View>
  );
}

function Notice({
  title,
  description,
  onBack,
}: {
  readonly title: string;
  readonly description: string;
  readonly onBack: () => void;
}) {
  return (
    <Page>
      <PageHeader title={c.title} onBack={onBack} backLabel={c.back} />
      <StateView kind="empty" title={title} description={description} />
    </Page>
  );
}

export function CopySheetScreen(props: CopySheetProps) {
  if (props.applicationId === undefined || !isApplicationId(props.applicationId))
    return (
      <Notice
        title="Page not found"
        description="That page does not exist or has moved."
        onBack={props.onBack}
      />
    );
  return <Loaded {...props} applicationId={props.applicationId} />;
}

function Loaded({
  applicationId,
  onBack,
  onOpenField,
  onOpenToday,
  openUrl,
  now = Date.now,
}: CopySheetProps & { readonly applicationId: string }) {
  const q = useQuery(sheetKey(applicationId), (call) => loadCopySheet(call, applicationId));
  const s = q.state;
  const back = { onBack, backLabel: c.back };
  if (s.status === 'loading') return <StateView kind="loading" />;
  if (s.status === 'error') {
    if (s.reason === 'not_found' && !s.offline)
      return (
        <Notice
          title="Page not found"
          description="That page does not exist or has moved."
          onBack={onBack}
        />
      );
    const kind = stateKindFor(s.reason, s.offline);
    if (kind === null) return null;
    return (
      <Page>
        <PageHeader title={c.title} {...back} />
        <StateView kind={kind} traceId={s.traceId} onRetry={q.refresh} />
      </Page>
    );
  }
  if (s.data === NOT_MANUAL)
    return <Notice title={c.title} description={NOT_MANUAL_TEXT} onBack={onBack} />;
  return (
    <Page refreshControl={<RefreshControl refreshing={q.refreshing} onRefresh={q.refresh} />}>
      {s.old ? <OldDataBanner fetchedAt={s.fetchedAt} now={now()} onRetry={q.refresh} /> : null}
      <PageHeader title={c.title} {...back} />
      <Sheet sheet={s.data} onOpenField={onOpenField} onOpenToday={onOpenToday} openUrl={openUrl} />
    </Page>
  );
}
