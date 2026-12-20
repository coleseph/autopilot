import Link from 'next/link';
import type { ReactNode } from 'react';

export default function AnswersLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav aria-label="Answers sections">
        <ul>
          <li>
            <Link href="/answers">Answers</Link>
          </li>
          <li>
            <Link href="/answers/self-id">Self-ID</Link>
          </li>
          <li>
            <Link href="/answers/voice">Voice</Link>
          </li>
        </ul>
      </nav>
      {children}
    </>
  );
}
