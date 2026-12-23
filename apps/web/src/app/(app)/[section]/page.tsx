import { EmptyState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { findSection, NAV_SECTIONS } from '../../../lib/nav.js';

interface Props {
  readonly params: Promise<{ section: string }>;
}

export function generateStaticParams() {
  return NAV_SECTIONS.filter((s) => s.slug !== 'today').map((s) => ({ section: s.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const section = findSection((await params).section);
  return { title: section?.label ?? 'Not found' };
}

export default async function SectionPage({ params }: Props) {
  const section = findSection((await params).section);
  if (!section) notFound();
  return (
    <>
      <h1>{section.label}</h1>
      <p>{section.summary}</p>
      <EmptyState title={section.emptyTitle} description={section.emptyDescription} />
    </>
  );
}
