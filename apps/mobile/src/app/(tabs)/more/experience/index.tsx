import { FakeData } from '../../../../config/fake-data';
import { ExperienceScreen } from '../../../../experience/ExperienceScreen';
import { SectionPlaceholder } from '../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the session is wired to screens.
export default function Screen() {
  return (
    <FakeData fallback={<SectionPlaceholder slug="experience" />}>
      <ExperienceScreen />
    </FakeData>
  );
}
