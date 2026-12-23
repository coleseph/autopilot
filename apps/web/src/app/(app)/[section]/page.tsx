import { EmptyState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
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
      {section.slug === 'settings' ? (
        <nav aria-label="Settings sections">
          <ul>
            <li>
              <Link href="/settings/notifications">Notifications</Link>
            </li>
            <li>
              <Link href="/settings/support">Support access</Link>
            </li>
          </ul>
        </nav>
      ) : null}
      <EmptyState title={section.emptyTitle} description={section.emptyDescription} />
    </>
  );
}
