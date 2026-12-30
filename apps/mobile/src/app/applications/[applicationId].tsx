import { useLocalSearchParams, useRouter } from 'expo-router';
import { isApplicationId } from '@autopilot/app-client/applications';
import { ApplicationScreen } from '../../applications/ApplicationScreen';
import { safeRoute } from '../../shell/routes';

/**
 * Application detail (T-918), web's `/applications/[applicationId]`. An id that is not a UUID never
 * reaches the API: the screen answers it as not found, as web does.
 */
export default function Screen() {
  const router = useRouter();
  const { applicationId } = useLocalSearchParams<{ applicationId: string }>();
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/applications');
  };
  return (
    <ApplicationScreen
      applicationId={isApplicationId(applicationId) ? applicationId : null}
      onBack={back}
      onNextStep={(step, id) => {
        router.push(safeRoute(step === 'review' ? `/review/${id}` : `/applications/${id}/copy`));
      }}
    />
  );
}
