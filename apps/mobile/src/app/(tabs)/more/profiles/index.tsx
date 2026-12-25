import { useRouter } from 'expo-router';
import { ProfilesScreen } from '../../../../profiles/profiles-screen';

/** Profiles (T-921), under the root's data layer (T-912 part 4). */
export default function Screen() {
  const router = useRouter();
  return (
    <ProfilesScreen
      onOpen={(id) => {
        router.push(`/more/profiles/${id}`);
      }}
    />
  );
}
