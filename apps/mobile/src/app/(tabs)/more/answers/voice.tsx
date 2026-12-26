import { useRouter } from 'expo-router';
import { goToSection } from '../../../../answers/sections';
import { VoiceScreen } from '../../../../answers/VoiceScreen';

/** The voice profile (T-923): writing samples and banned phrases. */
export default function Screen() {
  const router = useRouter();
  return (
    <VoiceScreen
      onSelectSection={(s) => {
        goToSection(router, s);
      }}
    />
  );
}
