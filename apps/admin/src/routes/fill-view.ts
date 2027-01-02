/** The "we fill, you send" part of the /terms page (T-754 part 2): fill entries and the switches. */
import type { FillSwitchRow } from '@autopilot/db/support';
import type { FillEntryRow } from '../fill-model.js';
import { html, raw, type Raw } from '../html.js';

const day = (d: Date) => d.toISOString().slice(0, 10);

function fillConfirmForm(e: FillEntryRow): Raw {
  return html`<div class="fill-terms-form" data-system="${e.entry.system}" data-hash="${e.hash}">
    <p>
      I have read <a href="${e.entry.termsUrl}" rel="noreferrer">${e.entry.termsUrl}</a> and confirm
      that entry <code>${e.hash}</code> matches what those terms allow when the person sends the
      form themselves.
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
    <button type="button" class="fill-terms-confirm">Confirm with security key</button>
  </div>`;
}

function fillEntryBlock(e: FillEntryRow, csrf: string): Raw {
  return html`<section>
    <h3>${e.entry.system}</h3>
    <p>
      Verdict in the register: ${e.entry.verdict}. Needs a confirmation by: ${e.entry.needs}. Read
      ${e.entry.readOn} by ${e.entry.readBy}; read again by ${e.entry.rereadBy}.
    </p>
    ${
      e.confirmations.length === 0
        ? html`<p class="note">No confirmation.</p>`
        : html`<ul>
            ${e.confirmations.map(
              (row) =>
                html`<li>
                  ${row.capacity} ${row.confirmedByEmail}, ${day(row.createdAt)}:
                  ${row.withdrawnAt === null ? 'not withdrawn' : 'withdrawn'}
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
          </ul>`
    }
    ${e.confirmed || e.entry.verdict !== 'fill_allowed' ? raw('') : fillConfirmForm(e)}
  </section>`;
}

function switchRow(s: FillSwitchRow): Raw {
  return html`<tr>
    <td>${s.system}</td>
    <td><b>${s.audience}</b></td>
    <td>${s.pilotPassed ? 'passed' : 'no passed run'}</td>
    <td>
      ${s.closedAt === null ? 'never closed' : `${s.closedReason ?? ''} on ${day(s.closedAt)}`}
    </td>
    <td>${s.changedBy}, ${day(s.changedAt)}</td>
  </tr>`;
}

export function fillSection(
  entries: readonly FillEntryRow[],
  switches: readonly FillSwitchRow[],
  csrf: string,
): Raw {
  return html`<h2>We fill, the person sends (T-754)</h2>
    <p class="note">
      Each system has its own switch. It starts at nobody, and a switch that cannot be read counts
      as nobody. This page only shows the switches; none can be changed here.
    </p>
    <table>
      <thead>
        <tr>
          <th>System</th>
          <th>Filling is on for</th>
          <th>Run on our own account</th>
          <th>Last closed</th>
          <th>Last change</th>
        </tr>
      </thead>
      <tbody>
        ${switches.map(switchRow)}
      </tbody>
    </table>
    <h3>Fill register</h3>
    ${
      entries.length === 0
        ? html`<p class="note">No entry yet. A system gets one when its terms have been read.</p>`
        : entries.map((e) => fillEntryBlock(e, csrf))
    }`;
}
