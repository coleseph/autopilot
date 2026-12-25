import { useRouter } from 'expo-router';
import { goToSection } from '../../../../answers/sections';
import { SelfIdScreen } from '../../../../answers/SelfIdScreen';

/** Self-identification (T-923): S3, so every answer is chosen on purpose and reading one asks for a step-up. */
export default function Screen() {
  const router = useRouter();
  return (
    <SelfIdScreen
      onSelectSection={(s) => {
        goToSection(router, s);
      }}
    />
  );
}
