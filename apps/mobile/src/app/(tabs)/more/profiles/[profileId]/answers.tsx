import { useLocalSearchParams } from 'expo-router';
import { AnswersScreen } from '../../../../../profiles/answers-screen';

/** A profile's answers (T-921), under the root's data layer (T-912 part 4). */
export default function Screen() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <AnswersScreen profileId={profileId} />;
}
