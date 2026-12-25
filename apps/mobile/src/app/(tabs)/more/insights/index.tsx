import { fakeCallIfBuilt } from '../../../../config/fake-call';
import { InsightsScreen } from '../../../../insights/InsightsScreen';
import { SectionPlaceholder } from '../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the session is wired to screens.
const call = fakeCallIfBuilt();

export default function Screen() {
  return call === null ? <SectionPlaceholder slug="insights" /> : <InsightsScreen call={call} />;
}
