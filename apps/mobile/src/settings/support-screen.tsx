/** Settings > Support access on the phone (T-931): grant, scope, duration, end, and the history. */
import { useState } from 'react';
import {
  DURATION_OPTIONS,
  FAILURE_TEXT,
  SCOPE_OPTIONS,
  createGrant,
  describeActivity,
  grantStatus,
  loadSupportPage,
  revokeGrant,
  scopeLabels,
  type SupportPageData,
} from '@autopilot/app-client/support';
import type { Call, Outcome } from '@autopilot/app-client';
import type { SupportDuration, SupportGrant, SupportScope } from '@autopilot/contracts';
import { keyOf, referenceOf, useData, useQuery, useWrite } from '../data';
import { useStepUp } from '../session/step-up/prompt';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  LoadingState,
  Page,
  PageHeader,
  RadioGroup,
  Section,
  Text,
} from '../ui';
import { callWithGrant } from './grant-call';
import { SUPPORT_COPY } from './copy';
import { WriteNotice } from './write-notice';

function GrantRow({ g, onEnd }: { g: SupportGrant; onEnd: (id: string) => void }) {
  const status = grantStatus(g, new Date());
  return (
    <Card>
      <Text bold>{scopeLabels(g.scopes)}</Text>
      <Badge tone={status === 'active' ? 'success' : 'neutral'}>{status}</Badge>
      <Text color="textMuted">Until {new Date(g.expiresAt).toLocaleString()}</Text>
      {status === 'active' ? (
        <Button
          variant="danger"
          onPress={() => {
            onEnd(g.id);
          }}
        >
          {SUPPORT_COPY.revokeLabel}
        </Button>
      ) : null}
    </Card>
  );
}

function GrantForm({ onGrant }: { onGrant: (scopes: SupportScope[], d: SupportDuration) => void }) {
  const [scopes, setScopes] = useState<SupportScope[]>([]);
  const [duration, setDuration] = useState<SupportDuration>('1h');
  const toggle = (s: SupportScope, on: boolean) => {
    setScopes((cur) => (on ? [...cur, s] : cur.filter((x) => x !== s)));
  };
  return (
    <Section
      title="Allow support access"
      description="Pick what support may see, and for how long."
    >
      {SCOPE_OPTIONS.map((o) => (
        <Checkbox
          key={o.value}
          label={o.label}
          hint={o.sees}
          checked={scopes.includes(o.value)}
          onChange={(on) => {
            toggle(o.value, on);
          }}
        />
      ))}
      <RadioGroup
        legend="For how long"
        options={DURATION_OPTIONS}
        value={duration}
        onChange={(v) => {
          setDuration(v as SupportDuration);
        }}
      />
      <Button
        disabled={scopes.length === 0}
        onPress={() => {
          onGrant(scopes, duration);
        }}
      >
        {SUPPORT_COPY.grantLabel}
      </Button>
    </Section>
  );
}

type Args =
  | { kind: 'grant'; scopes: SupportScope[]; duration: SupportDuration }
  | { kind: 'end'; id: string };

function sendFor(args: Args, c: Call): Promise<Outcome<unknown>> {
  return args.kind === 'grant'
    ? createGrant(c, { scopes: args.scopes, duration: args.duration })
    : revokeGrant(c, args.id);
}

function Ready({
  data,
  onGrant,
  onEnd,
}: {
  data: SupportPageData;
  onGrant: (scopes: SupportScope[], d: SupportDuration) => void;
  onEnd: (id: string) => void;
}) {
  return (
    <>
      <GrantForm onGrant={onGrant} />
      <Section title="Your grants">
        {data.grants.length === 0 ? (
          <EmptyState title="No grants" description="Support cannot see your account." />
        ) : (
          data.grants.map((g) => <GrantRow key={g.id} g={g} onEnd={onEnd} />)
        )}
      </Section>
      <Section title="History" description={data.hasMore ? 'Showing the latest 50 entries.' : ''}>
        {data.activity.length === 0 ? (
          <Text color="textMuted">Nothing yet.</Text>
        ) : (
          data.activity.map((a, i) => (
            <Text key={`${a.at}-${String(i)}`}>
              {new Date(a.at).toLocaleString()} · {describeActivity(a)}
            </Text>
          ))
        )}
      </Section>
    </>
  );
}

export function SupportScreen() {
  const { transport } = useData();
  const stepUp = useStepUp();
  const query = useQuery<SupportPageData>(keyOf('support.page'), loadSupportPage);
  const write = useWrite<Args, unknown>((call, args) => {
    // Allowing support access asks for a step-up first; the API decides, this only resumes it.
    return stepUp.perform(
      {
        label: args.kind === 'grant' ? SUPPORT_COPY.grantLabel : SUPPORT_COPY.revokeLabel,
        run: (grant) => sendFor(args, grant === undefined ? call : callWithGrant(transport, grant)),
      },
      'support',
    );
  });
  const act = async (args: Args) => {
    if ((await write.run(args))?.ok === true) query.refresh();
  };
  const s = query.state;
  return (
    <Page>
      <PageHeader title="Support access" description={SUPPORT_COPY.intro} />
      <WriteNotice state={write.state} text={FAILURE_TEXT} />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title="Could not load support access"
          description={FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' ? (
        <Ready
          data={s.data}
          onGrant={(scopes, duration) => void act({ kind: 'grant', scopes, duration })}
          onEnd={(id) => void act({ kind: 'end', id })}
        />
      ) : null}
    </Page>
  );
}
