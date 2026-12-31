/**
 * From a filled page to a press (T-957 D2 and section 3, steps 3 to 5): a permit, then its
 * redemption, then the click. The server decides at both, on the page as it stands. This is the only
 * code that sends `send.click`, and only right after the server answered `go`.
 */
import {
  ExtensionPageFacts,
  extensionSendPermit,
  extensionSendRedeem,
  type ExtensionSendOutcome,
} from '@autopilot/contracts';
import { z } from 'zod';
import { PAGE_STATES, type PageState } from '../../send-state.js';
import type { AuthedApi } from '../api.js';

export const PageStateReply = z.strictObject({ state: z.enum(PAGE_STATES) });
const ClickReply = z.union([
  z.strictObject({ clicked: z.literal(false) }),
  z.strictObject({ clicked: z.literal(true), state: z.enum(PAGE_STATES) }),
]);

export const OUTCOME_OF: Record<PageState, ExtensionSendOutcome> = {
  confirmed: 'submitted',
  check: 'challenge',
  errors: 'site_rejected',
  none: 'unclear',
};

export interface RedeemDeps {
  readonly api: AuthedApi;
  /** This build's target. A permit from another environment is never used (D8). */
  readonly target: string;
  readonly token: string;
  /** An answer could not be entered as approved: the server must not say yes. */
  readonly fillFailed: boolean;
  readonly askPage: (msg: object) => Promise<unknown>;
  readonly beforeRedeem: () => Promise<void>;
  readonly beforePress: () => Promise<void>;
  /** What the page after the press shows, when the press took the tab to another page. */
  readonly nextPage: () => Promise<unknown>;
}

/**
 * `settled`: the server said no and has already closed the attempt. A throw means that nothing was
 * pressed: no answer from the server is not a `go`, even if the server counted the redemption.
 */
export async function redeemAndPress(d: RedeemDeps): Promise<ExtensionSendOutcome | 'settled'> {
  const facts = async (): Promise<ExtensionPageFacts> => {
    const page = ExtensionPageFacts.parse(await d.askPage({ type: 'send.page' }));
    return d.fillFailed
      ? { ...page, issueKinds: [...new Set([...page.issueKinds, 'invalid_field' as const])] }
      : page;
  };
  const { token } = d;
  const permit = await d.api.call(extensionSendPermit, { body: { token, page: await facts() } });
  if ('refused' in permit) return 'settled';
  if (permit.env !== d.target) return 'not_clicked';

  const page = await facts();
  await d.beforeRedeem();
  const redeemed = await d.api.call(extensionSendRedeem, {
    body: { token, permit: permit.permit, page },
  });
  if (!('go' in redeemed)) return 'settled';
  // An interactive check never gets a `go`; the page refuses it as well.
  const checkClass = page.checkClass === 'passive' ? 'passive' : 'none';
  await d.beforePress();
  let answer: unknown;
  try {
    answer = await d.askPage({ type: 'send.click', url: page.url, checkClass });
  } catch {
    // The press took the tab to another page before it could answer.
    const after = PageStateReply.safeParse(await d.nextPage().catch(() => null));
    return after.success ? OUTCOME_OF[after.data.state] : 'unclear';
  }
  const said = ClickReply.safeParse(answer);
  if (!said.success) return 'unclear';
  return said.data.clicked ? OUTCOME_OF[said.data.state] : 'not_clicked';
}
