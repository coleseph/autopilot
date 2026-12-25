/**
 * Confirm it is you, on the phone (T-913, docs/design/T-901.md section 2.1). The browser runs the
 * web step-up; the app only carries a ticket out and a one-time code back, bound by PKCE. The
 * result is an opaque grant for one call. Nothing here returns a code, ticket or grant as text.
 */
import { authMobileStepUp, authMobileStepUpStart, callRoute } from '@autopilot/contracts';
import type { StepUpGrant } from '@autopilot/app-client';
import { formEncode } from '../encoding';
import { newPkce, newState } from '../pkce';
import { returnUrlOf, type SessionConfig, type SessionPorts } from '../ports';
import { codeFromReturn } from '../session';
import type { BearerTransport } from '../transport';

export type ConfirmFailure = 'cancelled' | 'failed';

export type ConfirmResult =
  | { readonly ok: true; readonly grant: StepUpGrant }
  | { readonly ok: false; readonly reason: ConfirmFailure };

const cancelled: ConfirmResult = { ok: false, reason: 'cancelled' };
const failed: ConfirmResult = { ok: false, reason: 'failed' };

/**
 * The page the API named, only if it is the step-up page on our own web origin with a ticket in the
 * fragment. Anything else is never opened, so a bad response cannot send the person elsewhere.
 */
function ticketUrl(raw: string, webOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.origin !== webOrigin || u.pathname !== '/m/step-up' || u.search !== '') return null;
  return /^#t=[A-Za-z0-9_-]{43}$/.test(u.hash) ? raw : null;
}

export async function confirmInBrowser(input: {
  readonly ports: SessionPorts;
  readonly config: SessionConfig;
  readonly transport: BearerTransport;
}): Promise<ConfirmResult> {
  const { ports, config, transport } = input;
  try {
    const pkce = await newPkce(ports.crypto);
    const state = newState(ports.crypto);
    const returnUrl = returnUrlOf(config);
    const started = await callRoute(
      authMobileStepUpStart,
      { body: { codeChallenge: pkce.challenge } },
      await transport.options(),
    );
    const page = ticketUrl(started.url, config.webOrigin);
    if (page === null) {
      ports.log?.('session.step_up', 'bad_url');
      return failed;
    }
    // The ticket stays first in the fragment; the return link and state go beside it.
    const url = `${page}&${formEncode({ redirect_uri: returnUrl, state })}`;
    const result = await ports.browser.openAuthSession(url, returnUrl);
    const code = result.type === 'success' ? codeFromReturn(result.url, returnUrl, state) : null;
    if (code === null) {
      ports.log?.('session.step_up', result.type === 'success' ? 'bad_return' : 'cancelled');
      return result.type === 'success' ? failed : cancelled;
    }
    const out = await callRoute(
      authMobileStepUp,
      { body: { code, codeVerifier: pkce.verifier } },
      await transport.options(),
    );
    return { ok: true, grant: transport.issueGrant(out.grant) };
  } catch {
    ports.log?.('session.step_up', 'exchange_failed');
    return failed;
  }
}
