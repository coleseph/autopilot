/** The /invites page (T-991): make a code, copy it once, cancel an unused one, see which were used. */
import type { InviteRow } from '@autopilot/db/support';
import { html, raw } from '../html.js';
import type { Ctx } from './env.js';
import { layout } from './views.js';

const day = (d: Date) => d.toISOString().slice(0, 10);

function stateOf(i: InviteRow, now: number): string {
  if (i.usedAt !== null) return `used ${day(i.usedAt)}`;
  if (i.cancelledAt !== null) return `cancelled ${day(i.cancelledAt)}`;
  return i.expiresAt.getTime() <= now ? 'expired' : `unused until ${day(i.expiresAt)}`;
}

const open = (i: InviteRow, now: number): boolean =>
  i.usedAt === null && i.cancelledAt === null && i.expiresAt.getTime() > now;

export function invitesPage(p: {
  readonly ctx: Ctx;
  readonly invites: readonly InviteRow[];
  readonly now: number;
}): string {
  return layout(
    p.ctx,
    'Invite codes',
    html`<h1>Invite codes</h1>
      <p>
        One code lets one person create an account, within 14 days. Nothing is sent to anyone: copy
        the code and pass it on yourself.
      </p>
      <button type="button" class="invite-create">Make a code with security key</button>
      <pre id="invite-code" hidden></pre>
      <p id="status" role="status"></p>
      <table>
        <tr>
          <th>Made</th>
          <th>State</th>
          <th></th>
        </tr>
        ${p.invites.map(
          (i) =>
            html`<tr>
              <td>${day(i.createdAt)}</td>
              <td>${stateOf(i, p.now)}</td>
              <td>
                ${
                  open(i, p.now)
                    ? html`<button type="button" class="invite-cancel" data-id="${i.id}">
                        Cancel with security key
                      </button>`
                    : raw('')
                }
              </td>
            </tr>`,
        )}
      </table>`,
  );
}
