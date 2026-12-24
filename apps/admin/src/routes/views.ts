/** Page pieces shared by the console routes. Split out of app.ts (T-818). */
import { html, page, type Raw } from '../html.js';
import type { Ctx } from './env.js';

export const layout = (ctx: Ctx, title: string, body: Raw, script?: string): string =>
  page(
    title,
    html`<p class="note">${ctx.staff.email} · ${ctx.staff.role}
        <form method="post" action="/auth/logout" class="inline"><input type="hidden" name="_csrf" value="${ctx.session.csrf}"><button>Sign out</button></form></p>
        ${body}`,
    script,
  );

export const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v);
};
