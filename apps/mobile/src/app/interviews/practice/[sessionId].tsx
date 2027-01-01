import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text } from '../../../ui';
import { realVoiceController } from '../../../practice/voice-native';
import { PracticeSessionScreen } from '../../../practice/session-screen';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** One practice session; a bad id is "not found" and the API is never asked (T-928). */
export default function SessionRoute() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const router = useRouter();
  if (!ID.test(sessionId)) return <Text accessibilityRole="alert">That could not be found.</Text>;
  return (
    <PracticeSessionScreen
      sessionId={sessionId}
      makeVoice={realVoiceController}
      onBack={() => {
        router.back();
      }}
    />
  );
}
