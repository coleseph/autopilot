import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import {
  pairFailureText,
  parsePairRequest,
  redirectAllowlist,
  type PairRequest,
} from '../../../../lib/extension-pair.js';
import { approvePairAction, declinePairAction, requestPairCodeAction } from './actions.js';

export const metadata: Metadata = { title: 'Connect the browser extension' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Hidden({ req }: { req: PairRequest }) {
  return (
    <>
      <input type="hidden" name="redirect_uri" value={req.redirectUri} />
      <input type="hidden" name="code_challenge" value={req.codeChallenge} />
      <input type="hidden" name="state" value={req.state} />
    </>
  );
}

function DeclineForm({ req }: { req: PairRequest }) {
  return (
    <form action={declinePairAction}>
      <Hidden req={req} />
      <Button type="submit" variant="secondary">
        Don&apos;t connect
      </Button>
    </form>
  );
}

function PairForm({
  req,
  errorText,
  challenge,
}: {
  req: PairRequest;
  errorText: string | null;
  challenge: string | undefined;
}) {
  return (
    <Card>
      <h1>
        {req.reconnect ? 'Reconnect Autopilot in this browser' : 'Connect the browser extension'}
      </h1>
      {errorText === null ? null : <p role="alert">{errorText}</p>}
      <p>
        The Autopilot extension (<strong>{req.build}</strong> build, ID{' '}
        <code>{req.extensionId}</code>) is asking to act for you. Once connected it can fill
        applications you approved on supported career sites. It never presses Submit; you do. You
        can disconnect it at any time from your devices list.
      </p>
      <p>Only continue if you just chose Connect in the extension yourself.</p>
      <form action={approvePairAction}>
        <Hidden req={req} />
        <label>
          Name for this browser{' '}
          <input
            name="deviceLabel"
            maxLength={80}
            defaultValue={req.deviceLabel ?? 'Chrome'}
            autoComplete="off"
          />
        </label>
        {challenge === undefined ? null : (
          <>
            <input type="hidden" name="challenge" value={challenge} />
            <label>
              Code from your authenticator app{' '}
              <input
                name="code"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                autoComplete="one-time-code"
              />
            </label>
          </>
        )}
        <Button type="submit">{req.reconnect ? 'Reconnect' : 'Connect'}</Button>
      </form>
      {challenge === undefined ? (
        <form action={requestPairCodeAction}>
          <Hidden req={req} />
          <p>Connecting needs a recent check that it is you.</p>
          <Button type="submit" variant="secondary">
            Check it is me
          </Button>
        </form>
      ) : null}
      <DeclineForm req={req} />
    </Card>
  );
}

export default async function PairExtensionPage({ searchParams }: Props) {
  const params = await searchParams;
  const parsed = parsePairRequest(params, redirectAllowlist(process.env.EXTENSION_REDIRECT_URIS));
  if (!parsed.ok) {
    return (
      <ErrorState
        title="This link can't connect an extension"
        description="Open Autopilot's browser extension and choose Connect again."
      />
    );
  }
  const req = parsed.request;
  const error = one(params.error);
  const challenge = one(params.challenge);
  const errorText = error === undefined ? null : pairFailureText(error);
  return <PairForm req={req} errorText={errorText} challenge={challenge} />;
}
