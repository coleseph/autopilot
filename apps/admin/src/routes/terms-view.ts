/** The /terms page (T-953 part 2c): register entries, their confirmations, the watcher's tasks. */
import type { FillSwitchRow, TermsTaskRow } from '@autopilot/db/support';
import type { FillEntryRow } from '../fill-model.js';
import { html, raw, type Raw } from '../html.js';
import { diffTermsText } from '../terms-diff.js';
import type { EntryRow } from '../terms-model.js';
import type { Ctx } from './env.js';
import { fillSection } from './fill-view.js';
import { layout } from './views.js';

export interface GrantRow {
  readonly id: string;
  readonly email: string;
  readonly isConfirmer: boolean;
}

export interface TermsPage {
  readonly ctx: Ctx;
  readonly entries: readonly EntryRow[];
  readonly tasks: readonly TermsTaskRow[];
  readonly fillEntries: readonly FillEntryRow[];
  readonly fillSwitches: readonly FillSwitchRow[];
  /** Present for an admin only: who holds the grant. */
  readonly people: readonly GrantRow[] | null;
  readonly banner?: Raw;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

function confirmationsOf(e: EntryRow, csrf: string): Raw {
  if (e.confirmations.length === 0) return html`<p class="note">No confirmation.</p>`;
  return html`<ul>
    ${e.confirmations.map(
      ({ row, counts }) =>
        html`<li>
          ${row.capacity} ${row.confirmedByEmail}, ${day(row.createdAt)}:
          ${row.withdrawnAt === null ? (counts ? 'counts now' : 'does not count (confirmer no longer holds the grant)') : 'withdrawn'}
          <br /><span class="note">${row.evidence}</span>
          ${
            row.withdrawnAt === null
              ? html`<form method="post" action="/terms/withdraw" class="inline">
                  <input type="hidden" name="_csrf" value="${csrf}" />
                  <input type="hidden" name="id" value="${row.id}" />
                  <button>Withdraw</button>
                </form>`
              : raw('')
          }
        </li>`,
    )}
  </ul>`;
}

function confirmForm(e: EntryRow): Raw {
  const employer = e.entry.employer ?? '';
  return html`<div
    class="terms-form"
    data-system="${e.entry.system}"
    data-employer="${employer}"
    data-hash="${e.hash}"
  >
    <p>
      I have read <a href="${e.entry.termsUrl}" rel="noreferrer">${e.entry.termsUrl}</a> and confirm
      that entry <code>${e.hash}</code> matches what those terms allow.
    </p>
    <label
      >Capacity
      <select class="terms-capacity">
        <option>owner</option>
        <option>counsel</option>
      </select></label
    >
    <label
      >Evidence (what you read, 1 to 500 characters)
      <textarea class="terms-evidence" required maxlength="500" rows="2"></textarea>
    </label>
    <button type="button" class="terms-confirm">Confirm with security key</button>
  </div>`;
}

function entryBlock(e: EntryRow, csrf: string): Raw {
  const open = e.needsConfirmation && !e.confirmations.some((c) => c.counts);
  return html`<section>
    <h3>${e.entry.system}${e.entry.employer === undefined ? '' : ` / ${e.entry.employer}`}</h3>
    <p>
      Verdict in the register: ${e.entry.verdict} (${e.entry.reason}). Sends today:
      <b>${e.mode}</b> (${e.reason}). Read ${e.entry.readOn} by ${e.entry.readBy}; read again by
      ${e.entry.rereadBy} (${e.daysToReread} days).
    </p>
    ${confirmationsOf(e, csrf)} ${open ? confirmForm(e) : raw('')}
  </section>`;
}

function diffBlock(t: TermsTaskRow): Raw {
  if (t.kind !== 'changed') return raw('');
  if (t.oldText === null || t.newText === null) {
    return html`<p class="note">
      One of the two stored copies is gone; read the page at its URL.
    </p>`;
  }
  const d = diffTermsText(t.oldText, t.newText);
  if (d.tooLarge)
    return html`<p class="note">The page is too large to compare here; read it at its URL.</p>`;
  return html`<div class="diff">
    <h4>Removed</h4>
    <ul>
      ${d.removed.map((s) => html`<li class="removed">${s}</li>`)}
    </ul>
    <h4>Added</h4>
    <ul>
      ${d.added.map((s) => html`<li class="added">${s}</li>`)}
    </ul>
  </div>`;
}

function taskBlock(t: TermsTaskRow, csrf: string): Raw {
  return html`<section>
    <h3>${t.kind}: <a href="${t.url}" rel="noreferrer">${t.url}</a></h3>
    <p class="note">Opened ${day(t.openedAt)}. Entries: ${t.entries.join(', ')}.</p>
    ${diffBlock(t)}
    <form method="post" action="/terms/tasks/close">
      <input type="hidden" name="_csrf" value="${csrf}" />
      <input type="hidden" name="id" value="${t.id}" />
      <label
        >What you did (10 to 500 characters)
        <textarea name="note" required minlength="10" maxlength="500" rows="2"></textarea>
      </label>
      <button>Close task</button>
    </form>
  </section>`;
}

function grantBlock(people: readonly GrantRow[]): Raw {
  return html`<h2>Who can confirm</h2>
    <p class="note">
      Only an admin gives or takes this, with a security key. A confirmation counts only while its
      confirmer is active and holds it.
    </p>
    <ul>
      ${people.map(
        (p) =>
          html`<li>
            ${p.email}: ${p.isConfirmer ? 'confirmer' : 'not a confirmer'}
            <button
              type="button"
              class="terms-grant"
              data-target="${p.id}"
              data-on="${String(!p.isConfirmer)}"
            >
              ${p.isConfirmer ? 'Remove' : 'Make confirmer'}
            </button>
          </li>`,
      )}
    </ul>`;
}

export function termsPage(p: TermsPage): string {
  const csrf = p.ctx.session.csrf;
  const open = p.tasks.filter((t) => t.closedAt === null);
  const closed = p.tasks.filter((t) => t.closedAt !== null);
  return layout(
    p.ctx,
    'Application terms',
    html`<h1>What each site's terms allow</h1>
      <meta name="csrf" content="${csrf}" />
      ${p.banner ?? raw('')}
      <p id="status" class="note"></p>
      <p class="note">
        The register is code. A confirmation binds to one entry's exact hash, so editing an entry
        makes the site one click again until it is confirmed again. A changed terms page changes
        nothing by itself: it opens a task here.
      </p>
      <h2>Open tasks (${open.length})</h2>
      ${open.length === 0 ? html`<p class="note">None.</p>` : open.map((t) => taskBlock(t, csrf))}
      <h2>Register</h2>
      ${p.entries.map((e) => entryBlock(e, csrf))}
      ${fillSection(p.fillEntries, p.fillSwitches, csrf)}
      ${p.people === null ? raw('') : grantBlock(p.people)}
      <h2>Recently closed tasks</h2>
      <ul>
        ${closed.map(
          (t) =>
            html`<li>
              ${t.kind} ${t.url}: ${t.closedByEmail ?? ''}
              ${t.closedAt === null ? '' : day(t.closedAt)}, ${t.note ?? ''}
            </li>`,
        )}
      </ul>`,
    '/static/admin.js',
  );
}
