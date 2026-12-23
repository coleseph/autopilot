import type { Metadata } from 'next';
import Link from 'next/link';
import { SETTINGS_PAGES } from '../../../lib/settings-pages.js';

export const metadata: Metadata = { title: 'Settings' };

export default function SettingsPage() {
  return (
    <>
      <h1>Settings</h1>
      <p>Your account, security, plan, data and connections.</p>
      <nav aria-label="Settings sections">
        <ul>
          {SETTINGS_PAGES.map((p) => (
            <li key={p.href}>
              <Link href={p.href}>{p.label}</Link>: {p.summary}
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
