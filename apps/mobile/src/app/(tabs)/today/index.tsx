import { useRouter, type Href } from 'expo-router';
import { TodayScreen } from '../../../today/TodayScreen';

export default function Screen() {
  const router = useRouter();
  return (
    <TodayScreen
      open={(href) => {
        router.push(href as Href);
      }}
    />
  );
}
