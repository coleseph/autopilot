/**
 * Which facts a public post may draw on (T-606). A post goes out under the user's name, so
 * only facts the user verified, marked public and did not mark "never use" qualify. Everything
 * else in the experience bank stays out of the prompt entirely.
 */
export interface FactRow {
  readonly id: string;
  readonly text: string | null;
  readonly isPublic: boolean;
  readonly neverUse: boolean;
  readonly userVerifiedAt: Date | null;
}

export interface PostFact {
  readonly id: string;
  readonly text: string;
}

export const MAX_POST_FACTS = 12;

export function eligiblePostFacts(rows: readonly FactRow[]): PostFact[] {
  const out: PostFact[] = [];
  for (const r of rows) {
    if (!r.isPublic || r.neverUse || r.userVerifiedAt === null) continue;
    const text = r.text?.trim() ?? '';
    if (text === '' || text.length > 2_000) continue;
    out.push({ id: r.id, text });
    if (out.length >= MAX_POST_FACTS) break;
  }
  return out;
}
