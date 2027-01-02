/**
 * Settings > Let employers find me on the phone (T-975 part 4b). Off until the person turns it on;
 * employers see an anonymous card; it ends on its own after 60 days; stopping removes the card at
 * once. Same five routes and words as the website. The blocked company names are company records,
 * never put in a route, a log or a metric.
 */
import { useState } from 'react';
import {
  BLOCK_WARNING,
  FACT_LABEL,
  VISIBILITY_FAILURE_TEXT,
  loadBlockSuggestions,
  loadVisibility,
  renewVisibility,
  saveVisibility,
  stopVisibility,
  visibilityStatus,
  type VisibilityBlockSuggestions,
  type VisibilityFacts,
  type VisibilityView,
} from '@autopilot/app-client/visibility';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { OldDataBanner } from '../shell/notes';
import {
  Button,
  Card,
  Checkbox,
  ErrorState,
  LoadingState,
  Page,
  PageHeader,
  Stack,
  Text,
} from '../ui';
import { WriteNotice } from './write-notice';

const FACT_KEYS = Object.keys(FACT_LABEL) as (keyof VisibilityFacts)[];
type Source = 'current_job' | 'past_job' | 'added';
interface Block {
  readonly companyId: string;
  readonly name: string;
  readonly source: Source;
  readonly ticked: boolean;
}

const INTRO =
  'Off until you turn it on. Employers see an anonymous card, never your name, and it ends on its own after 60 days.';

/** What the card would show, in the words an employer would see. */
function CardPreview({ view }: { readonly view: VisibilityView }) {
  const c = view.card;
  if (c === null) return null;
  return (
    <Card>
      <Stack>
        <Text bold accessibilityRole="header">
          What employers see
        </Text>
        <Text>
          {`${c.levelBand.replaceAll('_', ' ')} ${c.roleFamily}${c.regionCode === null ? '' : `, ${c.regionCode}`}${c.workModes.length === 0 ? '' : `, ${c.workModes.join(' or ')}`}`}
        </Text>
        {c.skillKeys.length === 0 ? null : <Text>{`Skills: ${c.skillKeys.join(', ')}`}</Text>}
      </Stack>
    </Card>
  );
}

function blocksOf(view: VisibilityView, sugg: VisibilityBlockSuggestions): Block[] {
  const chosen = new Set(view.blocks.map((b) => b.companyId));
  return [
    ...view.blocks.map((b) => ({ ...b, ticked: true })),
    ...sugg.matches
      .filter((m) => !chosen.has(m.companyId))
      .map((m) => ({ ...m, ticked: view.status !== 'active' })),
  ];
}

function BlockChecks({
  blocks,
  off,
  unmatched,
  onToggle,
}: {
  readonly blocks: readonly Block[];
  readonly off: ReadonlySet<string>;
  readonly unmatched: readonly string[];
  readonly onToggle: (companyId: string) => void;
}) {
  return (
    <Stack>
      <Text bold accessibilityRole="header">
        Hide your card from these companies
      </Text>
      {blocks.length === 0 ? <Text>No companies to suggest.</Text> : null}
      {blocks.map((b) => (
        <Checkbox
          key={b.companyId}
          label={b.name}
          checked={b.ticked !== off.has(b.companyId)}
          onChange={() => {
            onToggle(b.companyId);
          }}
        />
      ))}
      {unmatched.length === 0 ? null : (
        <Text>
          {`We could not match these employers, so they are not blocked: ${unmatched.join(', ')}.`}
        </Text>
      )}
    </Stack>
  );
}

function FactChecks({
  facts,
  onChange,
}: {
  readonly facts: VisibilityFacts;
  readonly onChange: (facts: VisibilityFacts) => void;
}) {
  return (
    <Stack>
      <Text bold accessibilityRole="header">
        What your card shows (your role and level always show)
      </Text>
      {FACT_KEYS.map((k) => (
        <Checkbox
          key={k}
          label={FACT_LABEL[k]}
          checked={facts[k]}
          onChange={(on) => {
            onChange({ ...facts, [k]: on });
          }}
        />
      ))}
    </Stack>
  );
}

function Choices({
  view,
  sugg,
  onSaved,
}: {
  readonly view: VisibilityView;
  readonly sugg: VisibilityBlockSuggestions;
  readonly onSaved: () => void;
}) {
  const [facts, setFacts] = useState<VisibilityFacts>(view.chosenFacts);
  const blocks = blocksOf(view, sugg);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [read, setRead] = useState(false);
  const write = useWrite<
    { facts: VisibilityFacts; blocks: { companyId: string; source: Source }[] },
    VisibilityView
  >((call, a) => saveVisibility(call, { chosenFacts: a.facts, blocks: a.blocks }));
  const save = () => {
    void write
      .run({
        facts,
        blocks: blocks
          .filter((b) => b.ticked !== off.has(b.companyId))
          .map((b) => ({ companyId: b.companyId, source: b.source })),
      })
      .then((out) => {
        if (out?.ok === true) onSaved();
      });
  };
  const toggle = (id: string) => {
    const next = new Set(off);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOff(next);
  };
  return (
    <Stack>
      <WriteNotice state={write.state} text={VISIBILITY_FAILURE_TEXT} />
      <FactChecks facts={facts} onChange={setFacts} />
      <BlockChecks blocks={blocks} off={off} unmatched={sugg.unmatched} onToggle={toggle} />
      <Text>{BLOCK_WARNING}</Text>
      <Checkbox label="I have read this" checked={read} onChange={setRead} />
      <Button variant="primary" disabled={!read} onPress={save}>
        {view.status === 'active' ? 'Save changes' : 'Turn on for 60 days'}
      </Button>
    </Stack>
  );
}

function ActiveActions({ onChanged }: { readonly onChanged: () => void }) {
  const renew = useWrite<undefined, VisibilityView>((call) => renewVisibility(call));
  const stop = useWrite<undefined, VisibilityView>((call) => stopVisibility(call));
  const go = (w: typeof renew) => {
    void w.run(undefined).then((out) => {
      if (out?.ok === true) onChanged();
    });
  };
  return (
    <Stack>
      <WriteNotice state={renew.state} text={VISIBILITY_FAILURE_TEXT} />
      <WriteNotice state={stop.state} text={VISIBILITY_FAILURE_TEXT} />
      <Button
        variant="secondary"
        onPress={() => {
          go(renew);
        }}
      >
        Renew for 60 days
      </Button>
      <Button
        variant="secondary"
        onPress={() => {
          go(stop);
        }}
      >
        Stop and remove my card
      </Button>
    </Stack>
  );
}

export function VisibilityScreen() {
  const view = useQuery<VisibilityView>(keyOf('visibility.get'), loadVisibility);
  const sugg = useQuery<VisibilityBlockSuggestions>(
    keyOf('visibility.blockSuggestions'),
    loadBlockSuggestions,
  );
  const refresh = () => {
    view.refresh();
    sugg.refresh();
  };
  const v = view.state;
  const s = sugg.state;
  const failed = v.status === 'error' ? v : s.status === 'error' ? s : null;
  return (
    <Page>
      <PageHeader title="Let employers find me" description={INTRO} />
      {v.status === 'loading' || s.status === 'loading' ? <LoadingState /> : null}
      {failed === null ? null : (
        <ErrorState
          title="We could not load this page"
          description={VISIBILITY_FAILURE_TEXT[failed.reason]}
          reference={referenceOf(failed.traceId)}
          onRetry={refresh}
        />
      )}
      {v.status === 'ready' && v.old ? (
        <OldDataBanner fetchedAt={v.fetchedAt} now={Date.now()} onRetry={refresh} />
      ) : null}
      {v.status === 'ready' && s.status === 'ready' ? (
        <Stack>
          <Text>{visibilityStatus(v.data)}</Text>
          <CardPreview view={v.data} />
          {v.data.status === 'active' ? <ActiveActions onChanged={refresh} /> : null}
          <Choices key={v.fetchedAt} view={v.data} sugg={s.data} onSaved={refresh} />
        </Stack>
      ) : null}
    </Page>
  );
}
