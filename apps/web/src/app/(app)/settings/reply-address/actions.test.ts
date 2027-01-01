/** The rejection choice and the restart (T-1016): only the two modes reach the API. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock('../../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/job-mail-api.js', () => ({
  chooseReplyAddress: () => Promise.resolve({ ok: true, value: { waitUntil: null } }),
  chooseRejectionMail: (_d: unknown, mode: string) => {
    calls.push(`mode:${mode}`);
    return Promise.resolve({ ok: true, value: { mode } });
  },
  resumeJobMail: () => {
    calls.push('resume');
    return Promise.resolve({ ok: true, value: { resumed: true } });
  },
}));

const { rejectionAction, resumeAction } = await import('./actions.js');
const form = (mode: string) => {
  const f = new FormData();
  f.set('mode', mode);
  return f;
};

describe('forwarding choices (T-1016)', () => {
  beforeEach(() => {
    calls.length = 0;
  });
  it('saves one of the two modes', async () => {
    await expect(rejectionAction(form('summary'))).rejects.toThrow('notice=rejections');
    expect(calls).toEqual(['mode:summary']);
  });
  it('refuses any other mode', async () => {
    await expect(rejectionAction(form('never'))).rejects.toThrow('error=invalid');
    expect(calls).toEqual([]);
  });
  it('starts forwarding again', async () => {
    await expect(resumeAction()).rejects.toThrow('notice=resumed');
    expect(calls).toEqual(['resume']);
  });
});
