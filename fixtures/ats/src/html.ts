const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Every dynamic value goes through this before reaching HTML. */
export function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

export function attrs(map: Record<string, string | number | boolean | undefined>): string {
  return Object.entries(map)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`))
    .join('');
}

export function page(opts: { title: string; vendor: string; body: string; head?: string }): string {
  return `<!doctype html>
<html lang="en" data-fixture="${esc(opts.vendor)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem}
label{display:block;font-weight:600;margin-top:1rem}input:not([type=checkbox]):not([type=radio]),select,textarea{width:100%;box-sizing:border-box;padding:.4rem}
.field-error,[role=alert]{color:#b00020;font-size:.9rem}[hidden]{display:none!important}button{margin-top:1.5rem;padding:.5rem 1.2rem}</style>
${opts.head ?? ''}
</head>
<body>
${opts.body}
</body>
</html>`;
}
