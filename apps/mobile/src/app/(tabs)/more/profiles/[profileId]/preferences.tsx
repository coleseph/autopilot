import { useLocalSearchParams } from 'expo-router';
import { PreferencesScreen } from '../../../../../profiles/preferences-screen';

/** A profile's job preferences (T-921), under the root's data layer (T-912 part 4). */
export default function Screen() {
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return <PreferencesScreen profileId={profileId} />;
}
