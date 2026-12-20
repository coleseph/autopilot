import type { Metadata } from 'next';
import { MainNav } from '../../../components/nav.js';

export const metadata: Metadata = { title: 'Menu' };

/** The no-JavaScript fallback for the phone Menu control (T-719 section 5): the same navigation. */
export default function MenuPage() {
  return (
    <>
      <h1>Menu</h1>
      <MainNav />
    </>
  );
}
