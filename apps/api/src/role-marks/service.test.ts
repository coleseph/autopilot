import { describe, expect, it, vi } from 'vitest';

const state = {
  changed: true,
  result: 'set' as 'set' | 'removed' | 'no_such_role' | 'limit',
  ids: [] as string[],
  audits: [] as { action: string; target: { type: string; id: string }; reason: string }[],
};
vi.mock('@autopilot/db', () => ({
  ROLE_MARK_LIMIT: 500,
  setRoleMark: (_tx: unknown, _u: string, roleId: string) =>
    Promise.resolve({ result: state.result, roleId, changed: state.changed }),
  listRoleMarks: () => Promise.resolve(state.ids),
}));
vi.mock('@autopilot/observability', () => ({
  writeAudit: (_tx: unknown, r: (typeof state.audits)[number]) => {
    state.audits.push(r);
    return Promise.resolve();
  },
}));

const { createRoleMarkService } = await import('./service.js');
const svc = createRoleMarkService();
const ROLE = '0190f000-0000-7000-8000-0000000000b1';

describe('role mark service (T-962)', () => {
  it('sets and clears a mark, and audits the role id only', async () => {
    state.result = 'set';
    expect(await svc.set({}, 'u', ROLE, 'hidden', true)).toEqual({ roleId: ROLE, on: true });
    state.result = 'removed';
    expect(await svc.set({}, 'u', ROLE, 'saved', false)).toEqual({ roleId: ROLE, on: false });
    expect(state.audits.map((a) => a.action)).toEqual(['role_mark.set', 'role_mark.clear']);
    expect(state.audits[0]?.target).toEqual({ type: 'job_role', id: `hidden:${ROLE}` });
  });

  it('writes no audit row when nothing changed', async () => {
    state.audits.length = 0;
    state.result = 'set';
    state.changed = false;
    await svc.set({}, 'u', ROLE, 'hidden', true);
    state.changed = true;
    expect(state.audits).toHaveLength(0);
  });

  it('says not found for a job that does not exist and conflict past the limit', async () => {
    state.audits.length = 0;
    state.result = 'no_such_role';
    await expect(svc.set({}, 'u', ROLE, 'saved', true)).rejects.toMatchObject({
      code: 'not_found',
    });
    state.result = 'limit';
    await expect(svc.set({}, 'u', ROLE, 'saved', true)).rejects.toMatchObject({ code: 'conflict' });
    expect(state.audits).toHaveLength(0);
  });

  it('lists the marked role ids', async () => {
    state.ids = [ROLE];
    expect(await svc.marked({}, 'u', 'saved')).toEqual({ roleIds: [ROLE] });
  });
});
