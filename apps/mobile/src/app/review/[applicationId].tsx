import { useLocalSearchParams, useRouter } from 'expo-router';
import { isApplicationId } from '@autopilot/app-client/applications';
import { ReviewScreen } from '../../review/ReviewScreen';

/**
 * Review an application (T-919), web's `/review/[applicationId]`. An id that is not a UUID never
 * reaches the API. Back returns to the application.
 */
export default function Screen() {
  const router = useRouter();
  const { applicationId } = useLocalSearchParams<{ applicationId: string }>();
  const id = isApplicationId(applicationId) ? applicationId : null;
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace(id === null ? '/applications' : `/applications/${id}`);
  };
  return <ReviewScreen applicationId={id} onBack={back} />;
}
