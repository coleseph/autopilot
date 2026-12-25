/**
 * T-908 criterion 3: a planted call to an outside host. It is not a `.test` file, so a normal jest run
 * never picks it up; tools/mobile-test/egress/planted.test.ts runs it on purpose and expects the
 * run to FAIL, which proves the guard is able to fail a test even when the code swallows the error.
 */
describe('planted egress', () => {
  it('calls a host outside loopback and ignores the refusal', async () => {
    await fetch('https://example.invalid/').catch(() => undefined);
  });
});
