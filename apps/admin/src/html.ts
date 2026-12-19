/** Tiny HTML templating: every interpolated value is escaped unless wrapped in `raw`. */
export class Raw {
  constructor(readonly value: string) {}
}
export const raw = (value: string): Raw => new Raw(value);

const MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const esc = (v: unknown): string => String(v).replace(/[&<>"']/g, (c) => MAP[c] as string);

export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    const part = Array.isArray(v)
      ? v.map((x) => (x instanceof Raw ? x.value : esc(x))).join('')
      : v instanceof Raw
        ? v.value
        : esc(v);
    out += part + (strings[i + 1] ?? '');
  });
  return new Raw(out);
}

export function page(title: string, body: Raw, script?: string): string {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} · Autopilot support</title>
        <link rel="stylesheet" href="/static/admin.css" />
      </head>
      <body>
        <main>${body}</main>
        ${script === undefined ? raw('') : raw(`<script src="${esc(script)}"></script>`)}
      </body>
    </html>`.value;
}
