import { useRouter } from 'expo-router';
import { TodayScreen } from '../../../today/TodayScreen';

/** The Today tab (T-916), under the one data layer at the app root (T-912 part 4). */
export default function Screen() {
  const router = useRouter();
  return (
    <TodayScreen
      open={(href) => {
        router.push(href);
      }}
    />
  );
}
