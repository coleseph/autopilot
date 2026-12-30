import { Linking } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { CopySheetScreen } from '../../../copy-sheet/CopySheetScreen';

/**
 * The copy sheet of a Manual-lane application (T-920), web's `/applications/[id]/copy`. The posting
 * opens in the system browser through `Linking`, never in a web view inside the app.
 */
export default function Screen() {
  const router = useRouter();
  const { applicationId } = useLocalSearchParams<{ applicationId: string }>();
  return (
    <CopySheetScreen
      applicationId={applicationId}
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace('/applications');
      }}
      onOpenField={(fieldId) => {
        router.push({
          pathname: '/applications/[applicationId]/copy/[fieldId]',
          params: { applicationId, fieldId },
        });
      }}
      onOpenToday={() => {
        router.navigate('/today');
      }}
      openUrl={(url) => {
        void Linking.openURL(url);
      }}
    />
  );
}
