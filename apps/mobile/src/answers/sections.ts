/** Where each tab of the answers screens goes. `replace`, so back does not step through the tabs. */
import type { useRouter } from 'expo-router';
import type { AnswersSection } from './common';

const ROUTE = {
  answers: '/more/answers',
  'self-id': '/more/answers/self-id',
  voice: '/more/answers/voice',
} as const satisfies Record<AnswersSection, string>;

export function goToSection(
  router: Pick<ReturnType<typeof useRouter>, 'replace'>,
  section: AnswersSection,
): void {
  router.replace(ROUTE[section]);
}
