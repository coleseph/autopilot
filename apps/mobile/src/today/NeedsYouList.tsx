/**
 * Answering a needs-you item (T-410 on web, T-916 here). Each choice web offers is here and sends the
 * same body through `resolveNeedsYou`: answer (save or use once), say what a question asks (T-956),
 * mark done, withdraw. The write runs
 * once per tap through `useWrite`: a second tap while it is pending does nothing, a write with no
 * response says the change may have gone through, and nothing retries by itself.
 */
import { useState } from 'react';
import { View } from 'react-native';
import {
  OUTCOME_TEXT,
  RESOLVE_FAILURE_TEXT,
  itemHeading,
  reasonText,
  resolveNeedsYou,
  type NeedsYouItem,
  type ResolveInput,
} from '@autopilot/app-client/needs-you';
import { TODAY_COPY } from '@autopilot/app-client/today';
import { OFFLINE_WRITE, UNKNOWN_OUTCOME, referenceOf, useWrite, type WriteState } from '../data';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  InlineStatus,
  RadioGroup,
  Select,
  Stack,
  Text,
  Textarea,
} from '../ui';

const MAX_ANSWER = 4000;

/** What a failed or blocked write says: closed wording, the offline text, or the unknown outcome. */
export function writeProblem(state: WriteState): { text: string; reference?: string } | undefined {
  if (state.status === 'blocked') return { text: OFFLINE_WRITE };
  if (state.status !== 'failed') return undefined;
  return {
    text: state.unknownOutcome ? UNKNOWN_OUTCOME : RESOLVE_FAILURE_TEXT[state.reason],
    reference: referenceOf(state.traceId),
  };
}

function Suggestion({ item }: { readonly item: NeedsYouItem }) {
  const [open, setOpen] = useState(false);
  if (item.suggestion === null) return null;
  return (
    <View>
      <Button
        variant="ghost"
        size="sm"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setOpen(!open);
        }}
      >
        {TODAY_COPY.suggestion.summary}
      </Button>
      {open ? (
        <Stack gap="2">
          <Text>{item.suggestion.text}</Text>
          {item.suggestion.facts.length > 0 ? (
            <Text bold>{TODAY_COPY.suggestion.basedOn}</Text>
          ) : null}
          {item.suggestion.facts.map((f) => (
            <Text key={f.id}>{`\u2022 ${f.text}`}</Text>
          ))}
        </Stack>
      ) : null}
    </View>
  );
}

/** Save or use once, and T-956's "for every employer" for a saved plain-question answer. */
function SaveChoices(p: {
  readonly item: NeedsYouItem;
  readonly save: string;
  readonly onSave: (v: string) => void;
  readonly offerReach: boolean;
  readonly reach: string;
  readonly onReach: (v: string) => void;
}) {
  const c = TODAY_COPY.answer;
  return (
    <>
      <RadioGroup
        legend={c.saveLegend}
        options={[
          ...(p.item.canSave ? [{ value: 'save', label: c.save }] : []),
          { value: 'once', label: c.once },
        ]}
        value={p.save}
        onChange={p.onSave}
      />
      {p.offerReach ? (
        <RadioGroup
          legend={c.reachLegend}
          options={[
            { value: 'here', label: c.reachHere },
            { value: 'everywhere', label: c.reachEverywhere },
          ]}
          value={p.reach}
          onChange={p.onReach}
        />
      ) : null}
    </>
  );
}

function FieldForm({
  item,
  disabled,
  send,
}: {
  readonly item: NeedsYouItem;
  readonly disabled: boolean;
  readonly send: (input: ResolveInput) => void;
}) {
  const [text, setText] = useState(item.suggestion?.text ?? '');
  const [save, setSave] = useState(item.canSave ? 'save' : 'once');
  const [reach, setReach] = useState('here');
  const offerReach = item.reuseChoice === true && save === 'save';
  const answer = text.trim();
  const c = TODAY_COPY.answer;
  return (
    <Stack>
      <Text bold>{item.questionText ?? c.fieldFallback}</Text>
      <Suggestion item={item} />
      <Field label={c.label} required>
        {item.options.length > 0 ? (
          <Select
            placeholder={c.choose}
            options={item.options.map((o) => ({ value: o, label: o }))}
            value={text === '' ? undefined : text}
            onChange={setText}
          />
        ) : (
          <Textarea value={text} onChangeText={setText} maxLength={MAX_ANSWER} numberOfLines={4} />
        )}
      </Field>
      <SaveChoices
        item={item}
        save={save}
        onSave={setSave}
        offerReach={offerReach}
        reach={reach}
        onReach={setReach}
      />
      <Button
        testID="needs-you-answer"
        disabled={disabled || answer === ''}
        onPress={() => {
          send({
            action: 'answer',
            text: answer.slice(0, MAX_ANSWER),
            save: save === 'save',
            ...(offerReach && reach === 'everywhere' ? { reuseEverywhere: true } : {}),
          });
        }}
      >
        {c.submit}
      </Button>
    </Stack>
  );
}

/** T-956 ask once: the person says which offered question this one is; nothing is preselected. */
function MappingChoice({
  item,
  disabled,
  send,
}: {
  readonly item: NeedsYouItem;
  readonly disabled: boolean;
  readonly send: (input: ResolveInput) => void;
}) {
  const [picked, setPicked] = useState('');
  const choices = item.mappingChoices ?? [];
  if (choices.length === 0) return null;
  const c = TODAY_COPY.mapping;
  return (
    <Stack>
      <RadioGroup
        legend={c.legend}
        options={choices.map((choice) => ({ value: choice.intentKey, label: choice.label }))}
        value={picked}
        onChange={setPicked}
      />
      <Text variant="sm" color="textMuted">
        {c.help}
      </Text>
      <Button
        testID="needs-you-mapping"
        variant="secondary"
        disabled={disabled || picked === ''}
        onPress={() => {
          send({ action: 'confirm_mapping', intentKey: picked });
        }}
      >
        {c.submit}
      </Button>
    </Stack>
  );
}

function ItemBody({
  item,
  disabled,
  send,
  onOpenSelfId,
}: {
  readonly item: NeedsYouItem;
  readonly disabled: boolean;
  readonly send: (input: ResolveInput) => void;
  readonly onOpenSelfId: () => void;
}) {
  const done = (label: string) => (
    <Button
      disabled={disabled}
      onPress={() => {
        send({ action: 'done' });
      }}
    >
      {label}
    </Button>
  );
  // Self-ID (S3) questions are never typed here: they are set, encrypted, on the self-ID screen.
  if (item.sensitive)
    return (
      <Stack>
        <Text bold>{item.questionText ?? TODAY_COPY.sensitive.fallback}</Text>
        <Text>{TODAY_COPY.sensitive.body}</Text>
        <Button variant="secondary" onPress={onOpenSelfId}>
          {TODAY_COPY.sensitive.open}
        </Button>
        {done(TODAY_COPY.sensitive.submit)}
      </Stack>
    );
  if (item.kind === 'field')
    return (
      <>
        <FieldForm item={item} disabled={disabled} send={send} />
        <MappingChoice item={item} disabled={disabled} send={send} />
      </>
    );
  return done(TODAY_COPY.done);
}

export function NeedsYouCard({
  item,
  onResolved,
  onOpenSelfId,
}: {
  readonly item: NeedsYouItem;
  readonly onResolved: (message: string) => void;
  readonly onOpenSelfId: () => void;
}) {
  const write = useWrite((call, input: ResolveInput) => resolveNeedsYou(call, item.id, input));
  const pending = write.state.status === 'pending';
  const problem = writeProblem(write.state);
  const send = (input: ResolveInput) => {
    void write.run(input).then((outcome) => {
      if (outcome?.ok === true) onResolved(OUTCOME_TEXT[outcome.value]);
    });
  };
  return (
    <Card accessibilityLabel={itemHeading(item)}>
      <Text variant="lg" bold accessibilityRole="header">
        {itemHeading(item)}
      </Text>
      <Badge tone="attention">Needs you</Badge>
      <Text>{reasonText(item.reason)}</Text>
      <ItemBody item={item} disabled={pending} send={send} onOpenSelfId={onOpenSelfId} />
      <Button
        variant="secondary"
        disabled={pending}
        onPress={() => {
          void ConfirmDialog({
            title: TODAY_COPY.withdraw,
            message: 'The application will not be sent. This cannot be undone.',
            confirmLabel: 'Withdraw',
            destructive: true,
          }).then((yes) => {
            if (yes) send({ action: 'withdraw' });
          });
        }}
      >
        {TODAY_COPY.withdraw}
      </Button>
      {problem === undefined ? null : (
        <>
          <InlineStatus tone="danger">{problem.text}</InlineStatus>
          {problem.reference === undefined ? null : (
            <Text variant="sm" color="textMuted">{`Reference: ${problem.reference}`}</Text>
          )}
        </>
      )}
    </Card>
  );
}
