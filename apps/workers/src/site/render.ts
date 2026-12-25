/**
 * Static site renderer (T-605). Every value is HTML-escaped text; the only attribute values that
 * come from the user are link URLs that passed `checkLink`. The page has no script, no inline style,
 * no images and no forms, and a CSP meta that forbids all of them, so even a rendering bug cannot
 * run user code. Output is a map of file name to content, ready to publish or export.
 */
import type { LinkScanner } from './links.js';
import { checkLink } from './links.js';
import { SiteInputSchema, type SiteInput } from './model.js';
import { themeCss } from './themes.js';

export const CSP =
  "default-src 'none'; style-src 'self'; img-src 'none'; script-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

export interface RenderOptions {
  readonly scanner: LinkScanner;
  /** Where to send abuse reports; shown in the footer of every site. */
  readonly abuseUrl: string;
}

export interface RenderedSite {
  readonly files: Readonly<Record<string, string>>;
  /** Links that were dropped, by reason. Shown to the user so they can fix them. */
  readonly droppedLinks: readonly { label: string; reason: string }[];
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

const REL = 'noopener noreferrer nofollow ugc';
const link = (url: string, label: string): string =>
  `<a href="${escapeHtml(url)}" rel="${REL}">${escapeHtml(label)}</a>`;

const LINK_LABELS = {
  github: 'GitHub',
  linkedin: 'LinkedIn',
  website: 'Website',
  email_contact: 'Contact',
} as const;

function roleHtml(r: SiteInput['roles'][number]): string {
  return (
    `<section><h3>${escapeHtml(r.title)}</h3>` +
    (r.employer || r.period
      ? `<p class="meta">${escapeHtml([r.employer, r.period].filter(Boolean).join(' · '))}</p>`
      : '') +
    (r.highlights.length > 0
      ? `<ul>${r.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>`
      : '') +
    '</section>'
  );
}

function pageHtml(input: SiteInput, body: string): string {
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(CSP)}">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta name="referrer" content="no-referrer">\n` +
    (input.indexable ? '' : '<meta name="robots" content="noindex, nofollow">\n') +
    `<title>${escapeHtml(input.name)}</title>\n<link rel="stylesheet" href="style.css">\n</head>\n` +
    `<body>\n<main>\n${body}\n</main>\n</body>\n</html>\n`
  );
}

export async function renderSite(raw: unknown, options: RenderOptions): Promise<RenderedSite> {
  const input: SiteInput = SiteInputSchema.parse(raw);
  const dropped: { label: string; reason: string }[] = [];

  const nav: string[] = [];
  for (const l of input.links) {
    const label = l.label ?? LINK_LABELS[l.kind];
    const v = await checkLink(l.url, options.scanner);
    if (v.ok) nav.push(`<li>${link(v.url, label)}</li>`);
    else dropped.push({ label, reason: v.reason });
  }

  const roles = input.roles.map(roleHtml).join('\n');

  const projects: string[] = [];
  for (const p of input.projects) {
    let title = escapeHtml(p.name);
    if (p.url !== undefined) {
      const v = await checkLink(p.url, options.scanner);
      if (v.ok) title = link(v.url, p.name);
      else dropped.push({ label: p.name, reason: v.reason });
    }
    projects.push(
      `<section><h3>${title}</h3>` +
        (p.description ? `<p>${escapeHtml(p.description)}</p>` : '') +
        '</section>',
    );
  }

  const abuse = await checkLink(options.abuseUrl, { isMalicious: () => false });
  const body = [
    `<h1>${escapeHtml(input.name)}</h1>`,
    input.headline ? `<p class="headline">${escapeHtml(input.headline)}</p>` : '',
    nav.length > 0 ? `<nav><ul>${nav.join('')}</ul></nav>` : '',
    input.summary ? `<p>${escapeHtml(input.summary)}</p>` : '',
    roles ? `<h2>Experience</h2>\n${roles}` : '',
    projects.length > 0 ? `<h2>Projects</h2>\n${projects.join('\n')}` : '',
    `<footer>Made with Autopilot${abuse.ok ? ` · ${link(abuse.url, 'Report abuse')}` : ''}</footer>`,
  ]
    .filter((s) => s !== '')
    .join('\n');

  const html = pageHtml(input, body);

  return {
    files: {
      'index.html': html,
      'style.css': themeCss(input.theme),
      'robots.txt': input.indexable ? 'User-agent: *\nAllow: /\n' : 'User-agent: *\nDisallow: /\n',
    },
    droppedLinks: dropped,
  };
}
