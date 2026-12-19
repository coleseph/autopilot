/** Maps a URL to the ATS board it belongs to (pure; fetches nothing). */
import type { AtsKind } from '@autopilot/contracts';
import { isKnownAtsHost, resolveJobUrl } from '../core/resolver.js';
import { SLUG } from './types.js';

export interface AtsBoard {
  readonly ats: AtsKind;
  readonly slug: string;
  readonly boardUrl: string;
}

function atsOfHost(host: string): AtsKind | undefined {
  if (host.includes('greenhouse')) return 'greenhouse';
  if (host.includes('lever')) return 'lever';
  if (host.includes('ashbyhq')) return 'ashby';
  return undefined;
}

function board(ats: AtsKind, slugRaw: string): AtsBoard | undefined {
  if (!SLUG.test(slugRaw)) return undefined;
  const slug = ats === 'ashby' ? slugRaw : slugRaw.toLowerCase();
  const base =
    ats === 'greenhouse'
      ? 'https://job-boards.greenhouse.io'
      : ats === 'lever'
        ? 'https://jobs.lever.co'
        : 'https://jobs.ashbyhq.com';
  return { ats, slug, boardUrl: `${base}/${slug}` };
}

/** A posting URL or a board-root URL on a known ATS host; anything else is undefined. */
export function boardFromUrl(input: string): AtsBoard | undefined {
  const r = resolveJobUrl(input);
  if (r.kind === 'ats_posting') return board(r.ats, r.boardSlug);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !isKnownAtsHost(url.hostname)) return undefined;
  const ats = atsOfHost(url.hostname.toLowerCase());
  if (!ats) return undefined;
  const parts = url.pathname.split('/').filter((p) => p !== '');
  const forSlug = url.searchParams.get('for');
  if (ats === 'greenhouse' && parts[0] === 'v1' && parts[1] === 'boards')
    return board(ats, parts[2] ?? '');
  if (ats === 'greenhouse' && forSlug !== null) return board(ats, forSlug);
  if (parts[0] === 'embed' || parts[0] === 'v1' || parts[0] === 'v0') return undefined;
  return board(ats, parts[0] ?? '');
}
