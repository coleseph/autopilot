import { useRouter } from 'expo-router';
import { AnswersScreen } from '../../../../answers/AnswersScreen';
import { goToSection } from '../../../../answers/sections';

/** The answers bank (T-923), under the root's data layer (T-912 part 4). */
export default function Screen() {
  const router = useRouter();
  return (
    <AnswersScreen
      onSelectSection={(s) => {
        goToSection(router, s);
      }}
    />
  );
}
