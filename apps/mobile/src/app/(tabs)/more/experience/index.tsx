import { ExperienceScreen } from '../../../../experience/ExperienceScreen';
import { realResumeUploadDeps } from '../../../../security/resume-upload-native';

const importDeps = realResumeUploadDeps();

/** The Experience bank (T-922), under the root's data layer (T-912 part 4). */
export default function Screen() {
  return <ExperienceScreen importDeps={importDeps} />;
}
