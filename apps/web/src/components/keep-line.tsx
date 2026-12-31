import Link from 'next/link';
import { hasStart, loadOffer } from '../lib/guest-offer-api.js';
import { KEPT_TEXT } from '../lib/keep-view.js';
import { serverDeps } from '../lib/server-api.js';

type Query = Promise<Record<string, string | string[] | undefined>>;

/**
 * What came of the keep page, or one line back to what the person said before signing in, for as long
 * as it is there (T-869 D2).
 */
export async function KeepLine({ searchParams }: { readonly searchParams?: Query }) {
  const code = (await searchParams)?.kept;
  return code === undefined ? <Waiting /> : <KeptNotice code={code} />;
}

async function Waiting() {
  const deps = await serverDeps();
  if (!hasStart(deps)) return null;
  const res = await loadOffer(deps);
  if (!res.ok || res.value === null) return null;
  return (
    <p>
      You told us what you are looking for before you signed in.{' '}
      <Link href="/keep">Save it or discard it</Link>
    </p>
  );
}

/** The result of the keep page, from `?kept=` (a closed set; anything else shows nothing). */
function KeptNotice({ code }: { readonly code: string | string[] | undefined }) {
  if (typeof code !== 'string' || !Object.hasOwn(KEPT_TEXT, code)) return null;
  return <p role="status">{KEPT_TEXT[code as keyof typeof KEPT_TEXT]}</p>;
}
