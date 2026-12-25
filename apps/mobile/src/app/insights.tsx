import { InsightsScreen } from '../insights/InsightsScreen';
import { fakeCallIfBuilt } from '../config/fake-call';

const call = fakeCallIfBuilt();

export default function Insights() {
  return <InsightsScreen call={call} />;
}
