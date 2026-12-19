/** Fixed themes (T-605). Static CSS authored here; user input never reaches a stylesheet. */
import type { ThemeName } from './model.js';

const BASE = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 var(--font);color:var(--fg);background:var(--bg)}
main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem}
h1{font-size:2rem;margin:0 0 .25rem}
h2{font-size:1.1rem;text-transform:uppercase;letter-spacing:.06em;margin:2.5rem 0 .75rem;color:var(--muted)}
h3{font-size:1.05rem;margin:0}
.headline{color:var(--muted);margin:0 0 1rem}
.meta{color:var(--muted);font-size:.9rem;margin:0 0 .5rem}
ul{padding-left:1.1rem;margin:.25rem 0 1.25rem}
a{color:var(--link)}
nav ul{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:1rem}
footer{margin-top:3rem;font-size:.85rem;color:var(--muted)}
`;

const VARS: Record<ThemeName, string> = {
  clean:
    ':root{--bg:#ffffff;--fg:#1a1a1a;--muted:#5f6368;--link:#0b57d0;--font:system-ui,-apple-system,Segoe UI,sans-serif}',
  dark: ':root{--bg:#14161a;--fg:#e8eaed;--muted:#9aa0a6;--link:#8ab4f8;--font:system-ui,-apple-system,Segoe UI,sans-serif}',
  serif:
    ':root{--bg:#fbf8f1;--fg:#2b2a27;--muted:#6b665c;--link:#7a3e00;--font:Georgia,Times New Roman,serif}',
};

export function themeCss(theme: ThemeName): string {
  return `${VARS[theme]}${BASE}`.trim() + '\n';
}
