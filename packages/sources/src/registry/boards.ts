/** Maps a URL to the ATS board it belongs to (pure; fetches nothing). */
import { ATS_KINDS, type AtsKind } from '@autopilot/contracts';
import { sourceOf } from './identity.js';

export interface AtsBoard {
  readonly ats: AtsKind;
  readonly slug: string;
  readonly boardUrl: string;
}

/**
 * A posting URL or a board-root URL on a known ATS host; anything else is undefined. The identity
 * rule is `sourceOf` (T-971 D1); this keeps to the systems people can add a board for today.
 */
export function boardFromUrl(input: string): AtsBoard | undefined {
  const source = sourceOf(input);
  if (source?.kind !== 'ats') return undefined;
  const { ats } = source;
  if (!(ATS_KINDS as readonly string[]).includes(ats)) return undefined;
  return { ats: ats as AtsKind, slug: source.slug, boardUrl: source.url };
}
