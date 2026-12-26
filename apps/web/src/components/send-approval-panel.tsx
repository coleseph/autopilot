import type { Profile, SendApprovalView } from '@autopilot/contracts';
import { Badge, Button, Card } from '@autopilot/ui';
import {
  saveSendApprovalAction,
  sendCodeAction,
  stopSendingAction,
} from '../app/(app)/settings/sending/actions.js';
import {
  isSendingOn,
  isTextOutdated,
  scopeFromQuery,
  statusLine,
  type SendReturn,
} from '../lib/send-approval-view.js';
import { StepUpPrompt } from './step-up-prompt.js';

type Query = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

/** The fixed approval text, exactly as the API serves it. Nothing here restates or shortens it. */
export function SendText({ view }: { view: SendApprovalView }) {
  const t = view.text;
  return (
    <div>
      <h3>{t.title}</h3>
      <p>{t.intro}</p>
      <p>{t.answersNote}</p>
      <p>{t.checked}</p>
      <p>{t.stopping}</p>
    </div>
  );
}

function HiddenScope({
  version,
  back,
  scope,
}: {
  version: number;
  back: SendReturn;
  scope: NonNullable<ReturnType<typeof scopeFromQuery>>['scope'];
}) {
  return (
    <>
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="returnTo" value={back} />
      {scope.profileIds.map((id) => (
        <input key={id} type="hidden" name="profileId" value={id} />
      ))}
      <input type="hidden" name="dailyLimit" value={scope.dailyLimit} />
      <input type="hidden" name="minFit" value={scope.minFit} />
      {scope.answerGroups.map((g) => (
        <input key={g} type="hidden" name="answerGroup" value={g} />
      ))}
      {scope.excludedCompanyIds.map((id) => (
        <input key={id} type="hidden" name="excludedCompanyId" value={id} />
      ))}
    </>
  );
}

/** The scope form: what the person agrees to, as a closed list. Nothing is ticked on a first grant except the text's defaults. */
export function ScopeForm({
  view,
  profiles,
  back,
  submitLabel,
  equalWeight = false,
}: {
  view: SendApprovalView;
  profiles: readonly Profile[];
  back: SendReturn;
  submitLabel: string;
  /** The onboarding step shows this button beside "Show me each one first": the same weight (D14). */
  equalWeight?: boolean;
}) {
  const stored = view.approval?.scope;
  const labels = view.text.labels;
  const chosen = new Set(stored?.profileIds ?? []);
  const groups = new Set(
    stored?.answerGroups ?? view.text.answerGroups.filter((g) => g.default).map((g) => g.key),
  );
  return (
    <form action={saveSendApprovalAction}>
      <input type="hidden" name="version" value={view.version} />
      <input type="hidden" name="returnTo" value={back} />
      {(stored?.excludedCompanyIds ?? []).map((id) => (
        <input key={id} type="hidden" name="excludedCompanyId" value={id} />
      ))}
      <fieldset>
        <legend>{labels['profiles']}</legend>
        {profiles.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              name="profileId"
              value={p.id}
              defaultChecked={chosen.has(p.id)}
            />{' '}
            {p.name}
          </label>
        ))}
      </fieldset>
      <p>
        <label>
          {labels['daily_limit']}{' '}
          <input
            name="dailyLimit"
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            required
            defaultValue={stored?.dailyLimit ?? 5}
          />
        </label>
      </p>
      <p>
        <label>
          {labels['min_fit']}{' '}
          <input
            name="minFit"
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            required
            defaultValue={stored?.minFit ?? 0}
          />
        </label>
      </p>
      <fieldset>
        <legend>{labels['answers']}</legend>
        {view.text.answerGroups.map((g) => (
          <label key={g.key}>
            <input
              type="checkbox"
              name="answerGroup"
              value={g.key}
              defaultChecked={groups.has(g.key)}
            />{' '}
            {g.label}
          </label>
        ))}
      </fieldset>
      <Button type="submit" {...(equalWeight ? { variant: 'secondary' as const } : {})}>
        {submitLabel}
      </Button>
    </form>
  );
}

/** The one stop button (D7). It needs no step-up and no confirmation: stopping is never harder than starting. */
export function StopButton() {
  return (
    <form action={stopSendingAction}>
      <Button type="submit" variant="danger">
        Stop automatic sending
      </Button>
    </form>
  );
}

/**
 * The send approval card: status, the text, the scope form and the stop button, or the code box when
 * the API asked for a step-up. The page that shows it supplies the profiles and the address query.
 */
export function SendApprovalPanel({
  view,
  profiles,
  q,
  back,
}: {
  view: SendApprovalView;
  profiles: readonly Profile[];
  q: Query;
  back: SendReturn;
}) {
  const on = isSendingOn(view);
  if (first(q.stepup) === 'grant') {
    const carried = scopeFromQuery(q);
    if (carried !== undefined) {
      return (
        <StepUpPrompt
          title="Confirm it is you"
          intro="Turning on or widening automatic sending needs a fresh check. Nothing is saved until you enter the code."
          action="grant"
          challenge={first(q.challenge)}
          requestCode={sendCodeAction}
          resume={saveSendApprovalAction}
          confirmLabel="Confirm and save"
          requestFields={
            <HiddenScope version={carried.version} back={back} scope={carried.scope} />
          }
        >
          <HiddenScope version={carried.version} back={back} scope={carried.scope} />
        </StepUpPrompt>
      );
    }
  }
  return (
    <Card>
      <h2>
        How applications are sent{' '}
        <Badge>{on ? 'Automatic' : isTextOutdated(view) ? 'Paused' : 'You review each one'}</Badge>
      </h2>
      <p role="status">{statusLine(view)}</p>
      {isTextOutdated(view) ? (
        <p role="alert">
          The wording changed after you agreed to it. Read it again and confirm to turn automatic
          sending back on.
        </p>
      ) : null}
      {view.approval !== null && on ? (
        <p>
          Agreed{' '}
          <time dateTime={view.approval.grantedAt}>
            {new Date(view.approval.grantedAt).toUTCString()}
          </time>{' '}
          to version {String(view.approval.textVersion)} of this wording. Last changed{' '}
          <time dateTime={view.approval.changedAt}>
            {new Date(view.approval.changedAt).toUTCString()}
          </time>
          .
        </p>
      ) : null}
      <SendText view={view} />
      <ScopeForm
        view={view}
        profiles={profiles}
        back={back}
        submitLabel={
          on
            ? 'Save changes'
            : back === '/onboarding'
              ? 'Send for me, within my limits'
              : 'Turn on automatic sending'
        }
        equalWeight={back === '/onboarding'}
      />
      {on ? <StopButton /> : null}
    </Card>
  );
}
