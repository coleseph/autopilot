import { useRouter } from 'expo-router';
import { PracticeScreen } from '../../../practice/practice-screen';

/** Practice interviews, on the root stack beside the prep pack (T-928). */
export default function Screen() {
  const router = useRouter();
  return (
    <PracticeScreen
      onBack={() => {
        router.back();
      }}
      onOpenSession={(sessionId) => {
        router.push({ pathname: '/interviews/practice/[sessionId]', params: { sessionId } });
      }}
    />
  );
}
