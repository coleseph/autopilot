import { useRouter } from 'expo-router';
import { InterviewsData } from '../../../interviews/data';
import { InterviewsScreen } from '../../../interviews/queue-screen';

export default function Screen() {
  const router = useRouter();
  return (
    <InterviewsData>
      <InterviewsScreen
        onOpenPrep={(itemId) => {
          router.push({ pathname: '/interviews/[itemId]/prep', params: { itemId } });
        }}
      />
    </InterviewsData>
  );
}
