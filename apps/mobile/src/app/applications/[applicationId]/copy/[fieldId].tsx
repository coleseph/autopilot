import { useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { RevealFieldScreen } from '../../../../copy-sheet/RevealFieldScreen';

/** One hidden answer of the copy sheet (T-920), web's `/applications/[id]/copy/[fieldId]`. */
export default function Screen() {
  const router = useRouter();
  const path = usePathname();
  const { applicationId, fieldId } = useLocalSearchParams<{
    applicationId: string;
    fieldId: string;
  }>();
  return (
    <RevealFieldScreen
      applicationId={applicationId}
      fieldId={fieldId}
      path={path}
      onBack={() => {
        if (router.canGoBack()) router.back();
        else
          router.replace({
            pathname: '/applications/[applicationId]/copy',
            params: { applicationId },
          });
      }}
    />
  );
}
