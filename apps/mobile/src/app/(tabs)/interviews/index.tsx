import { useRouter } from 'expo-router';
import { InterviewsScreen } from '../../../interviews/queue-screen';

/** The interview queue (T-927). It shares the root's cache with the prep pack (T-912 part 4). */
export default function Screen() {
  const router = useRouter();
  return (
    <InterviewsScreen
      onOpenPractice={() => {
        router.push('/interviews/practice');
      }}
      onOpenPrep={(itemId) => {
        router.push({ pathname: '/interviews/[itemId]/prep', params: { itemId } });
      }}
    />
  );
}
