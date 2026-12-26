import { useLocalSearchParams, useRouter } from 'expo-router';
import { ProfileScreen } from '../../../../../profiles/profile-screen';

/** One profile (T-921), under the root's data layer (T-912 part 4). */
export default function Screen() {
  const router = useRouter();
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return (
    <ProfileScreen
      profileId={profileId}
      onOpenSection={(section) => {
        router.push(`/more/profiles/${profileId}/${section}`);
      }}
    />
  );
}
