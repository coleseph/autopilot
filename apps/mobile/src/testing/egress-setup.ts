/** jest `setupFilesAfterEnv` (T-908 L1): every test runs behind the egress guard. */
import { installEgressGuard } from './egress';

const guard = installEgressGuard(globalThis);

afterEach(() => {
  const refused = guard.take();
  if (refused.length > 0)
    throw new Error(`test reached a host other than loopback: ${[...new Set(refused)].join(', ')}`);
});
