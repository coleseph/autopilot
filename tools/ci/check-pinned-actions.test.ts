import { describe, expect, it } from 'vitest';
import { checkDir, checkWorkflowText } from './check-pinned-actions.ts';

const SHA = '11bd71901bbe5b1630ceea73d27597364c9af683';

describe('check-pinned-actions', () => {
  it('fails a tag ref', () => {
    expect(checkWorkflowText('w.yml', '- uses: actions/checkout@v4')).toHaveLength(1);
  });
  it('fails a branch ref', () => {
    expect(checkWorkflowText('w.yml', '      uses: actions/checkout@main')).toHaveLength(1);
  });
  it('passes a 40-hex SHA with a tag comment', () => {
    expect(checkWorkflowText('w.yml', `- uses: actions/checkout@${SHA} # v4.2.2`)).toHaveLength(0);
  });
  it('passes a local action', () => {
    expect(checkWorkflowText('w.yml', '- uses: ./.github/actions/setup')).toHaveLength(0);
  });
  it('requires a digest on docker refs', () => {
    expect(checkWorkflowText('w.yml', '- uses: docker://alpine:3')).toHaveLength(1);
  });
  it('fails the seeded unpinned fixture and passes the pinned one', () => {
    expect(checkDir('tools/ci/fixtures/pinned/bad').length).toBeGreaterThan(0);
    expect(checkDir('tools/ci/fixtures/pinned/good')).toHaveLength(0);
  });
  it('passes the real .github directory', () => {
    expect(checkDir('.github')).toEqual([]);
  });
});
