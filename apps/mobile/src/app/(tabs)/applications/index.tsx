import { useRouter } from 'expo-router';
import { ApplicationsScreen } from '../../../applications/ApplicationsScreen';

/** The Applications tab (T-918). A card opens the detail on the root stack, so back returns here. */
export default function Screen() {
  const router = useRouter();
  return (
    <ApplicationsScreen
      onOpen={(id) => {
        router.push({ pathname: '/applications/[applicationId]', params: { applicationId: id } });
      }}
      onFindJobs={() => {
        router.navigate('/jobs');
      }}
    />
  );
}
