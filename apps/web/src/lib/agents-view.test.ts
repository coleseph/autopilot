import type { AgentActionView } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { DENIAL_TEXT, groupActions, isAgentDenial, isMailto } from './agents-view.js';

const base: AgentActionView = {
  id: '0190f000-0000-7000-8000-0000000000b1',
  agentType: 'outreach',
  kind: 'outreach_email',
  status: 'pending_approval',
  createdAt: '2026-12-20T00:00:00.000Z',
  expiresAt: '2026-12-27T00:00:00.000Z',
  channel: 'mailto',
  recipientName: 'Pat Lee',
  recipientEmailMasked: 'p•••@acme.com',
  subject: 'Hello',
  body: 'Hi Pat',
};
const NOW = new Date('2026-12-21T00:00:00Z');

describe('agents view (T-724)', () => {
  it('groups drafts: waiting, approved, and everything decided or expired', () => {
    const g = groupActions(
      [
        base,
        { ...base, id: 'b', status: 'approved' },
        { ...base, id: 'c', status: 'executed' },
        { ...base, id: 'd', status: 'rejected' },
        { ...base, id: 'e', expiresAt: '2026-12-20T12:00:00.000Z' },
      ],
      NOW,
    );
    expect(g.pending.map((a) => a.id)).toEqual([base.id]);
    expect(g.approved.map((a) => a.id)).toEqual(['b']);
    expect(g.history.map((a) => a.id)).toEqual(['c', 'd', 'e']);
  });
  it('has a plain-words reason for every closed denial code, and no others', () => {
    for (const code of Object.keys(DENIAL_TEXT)) expect(isAgentDenial(code)).toBe(true);
    expect(isAgentDenial('internal_error')).toBe(false);
    expect(isAgentDenial('toString')).toBe(false);
  });
  it('accepts only a plain mailto link for the hand-off', () => {
    expect(isMailto('mailto:pat@acme.com?subject=Hi&body=Hello')).toBe(true);
    expect(isMailto('javascript:alert(1)')).toBe(false);
    expect(isMailto('https://evil.example/mailto:x')).toBe(false);
    expect(isMailto('mailto:a@b.c d')).toBe(false);
  });
});
