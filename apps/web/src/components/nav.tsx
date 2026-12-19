'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { isActive, NAV_SECTIONS } from '../lib/nav.js';

export function MainNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="ap-nav">
        {NAV_SECTIONS.map((s) => (
          <li key={s.slug}>
            <Link
              className="ap-nav__link"
              href={s.href}
              {...(isActive(s.href, pathname) ? { 'aria-current': 'page' as const } : {})}
            >
              {s.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
