import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text } from '../../../ui';
import { InterviewsData } from '../../../interviews/data';
import { PrepScreen } from '../../../interviews/prep-screen';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The prep pack, on the root stack so the tab bar stays out of the way (T-927). */
export default function PrepRoute() {
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const router = useRouter();
  if (!ID.test(itemId)) return <Text accessibilityRole="alert">That could not be found.</Text>;
  return (
    <InterviewsData>
      <PrepScreen
        itemId={itemId}
        onBack={() => {
          router.back();
        }}
      />
    </InterviewsData>
  );
}
