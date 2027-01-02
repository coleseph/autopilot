/**
 * In-memory introduction source for browser tests only. A request is answered at once with a fixed
 * two-sentence draft (or a refusal for the kinds that need the person's words), so build, edit and
 * practise can be exercised without the API, a worker or a model.
 */
import type { IntroRequestView, IntroVersionView } from '@autopilot/contracts';
import { INTRO_NEEDS_WORDS } from '@autopilot/app-client/introduce';
import type { IntroduceSource } from './source.js';

const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });

const LEAD = 'I build payments systems and I keep them running.';

/** The fixed draft: one fact-backed sentence, then the person's own words as typed. */
function draftOf(
  id: string,
  input: { readonly kind: IntroVersionView['kind']; readonly profileKey: string },
  words: readonly string[],
  createdAt: string,
): IntroVersionView {
  const text = [LEAD, ...words].join(' ');
  return {
    id,
    kind: input.kind,
    profileKey: input.profileKey,
    pieces: [{ text: LEAD, own: false }, ...words.map((w) => ({ text: w, own: true }))],
    text,
    seconds: Math.max(1, Math.round((text.split(/\s+/u).length / 150) * 60)),
    edited: false,
    createdAt,
  };
}

export function createFixtureIntroduceSource(): IntroduceSource {
  const versions: IntroVersionView[] = [];
  const requests: IntroRequestView[] = [];
  let n = 0;
  const id = () => `018f0000-0000-7000-8000-${String(++n).padStart(12, '0')}`;
  const now = () => new Date('2027-01-01T12:00:00Z').toISOString();
  return {
    list: () => ok({ versions: [...versions].reverse(), requests: [...requests].reverse() }),
    request: (input) => {
      const words = input.ownWords.filter((w) => w.trim() !== '');
      const needs = INTRO_NEEDS_WORDS.includes(input.kind) && words.length === 0;
      const base = { id: id(), kind: input.kind, profileKey: input.profileKey, createdAt: now() };
      if (needs) {
        const r: IntroRequestView = {
          ...base,
          status: 'refused',
          refusal: 'needs_own_words',
          versionId: null,
        };
        requests.push(r);
        return ok(r);
      }
      const v = draftOf(id(), input, words, now());
      versions.push(v);
      const r: IntroRequestView = { ...base, status: 'ready', refusal: null, versionId: v.id };
      requests.push(r);
      return ok(r);
    },
    edit: (versionId, text) => {
      const from = versions.find((v) => v.id === versionId);
      if (from === undefined)
        return Promise.resolve({ ok: false as const, reason: 'not_found' as const });
      const v: IntroVersionView = {
        ...from,
        id: id(),
        pieces: [{ text, own: true }],
        text,
        seconds: Math.max(1, Math.round((text.split(/\s+/u).length / 150) * 60)),
        edited: true,
        createdAt: now(),
      };
      versions.push(v);
      return ok(v);
    },
    remove: (versionId) => {
      const i = versions.findIndex((v) => v.id === versionId);
      if (i < 0) return Promise.resolve({ ok: false as const, reason: 'not_found' as const });
      versions.splice(i, 1);
      return ok(true as const);
    },
    dismiss: (requestId) => {
      const i = requests.findIndex((r) => r.id === requestId && r.status !== 'queued');
      if (i < 0) return Promise.resolve({ ok: false as const, reason: 'not_found' as const });
      requests.splice(i, 1);
      return ok(true as const);
    },
  };
}
