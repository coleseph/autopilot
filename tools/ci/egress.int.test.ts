import { describe, expect, it } from 'vitest';

// Doc 06 section 2: no test may reach the public internet. In CI the runner egress is blocked
// except registries (harden-runner), so a request to a public host must fail fast.
describe.skipIf(process.env['CI'] !== 'true')('egress is blocked in CI', () => {
  it('rejects an outbound request to a public host', async () => {
    await expect(
      fetch('https://example.com', { signal: AbortSignal.timeout(5000) }),
    ).rejects.toThrow();
  });
});
