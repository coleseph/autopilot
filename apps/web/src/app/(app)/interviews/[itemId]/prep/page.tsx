import { notFound, redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ itemId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** T-847 AC 4: the old preparation address opens the interview, on the section it named. */
export default async function PrepRedirect({ params, searchParams }: Props) {
  const { itemId } = await params;
  const { tab } = await searchParams;
  if (!ID.test(itemId)) notFound();
  redirect(
    typeof tab === 'string'
      ? `/interviews/${itemId}?tab=${encodeURIComponent(tab)}`
      : `/interviews/${itemId}`,
  );
}
