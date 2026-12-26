import { readFileSync } from 'node:fs';
import path from 'node:path';
import { badgeCount, needsRegister } from './badge';
import { KIND_INFO, PUSH_KINDS, routeForPush } from './kinds';
import { planPermission } from './permission';

describe('notifications on the phone (T-935)', () => {
  it('T-935 part 1: every kind the server sends has a tap target that opens a screen', () => {
    const file = path.resolve(__dirname, '../../../workers/src/notify/kinds.ts');
    const text = readFileSync(file, 'utf8');
    const block = /export const KINDS = \[([^\]]*)\]/u.exec(text)?.[1] ?? '';
    const server = [...block.matchAll(/'([a-z_]+)'/gu)].map((m) => m[1]);
    expect(server.sort()).toEqual([...PUSH_KINDS].sort());
    for (const kind of PUSH_KINDS) {
      expect(routeForPush({ kind, nid: 'x' })).toMatch(/^\/[a-z/]+$/u);
    }
    expect(routeForPush({ kind: 'needs_you' })).toBe('/today');
    expect(routeForPush({ kind: 'interview' })).toBe('/interviews');
  });

  it('T-935 part 1: an unknown kind or a malformed payload opens Today', () => {
    for (const data of [undefined, null, 'x', {}, { kind: 'drop_table' }, { kind: 7 }]) {
      expect(routeForPush(data)).toBe('/today');
    }
  });

  it('T-935 AC 2: lock-screen text never names a job, company or person', () => {
    for (const kind of PUSH_KINDS) {
      const { title, body } = KIND_INFO[kind];
      expect(`${title} ${body}`).not.toMatch(/\{|\$|%s|company|job title|recruiter/iu);
      expect(title.length).toBeGreaterThan(0);
    }
  });

  it('T-935 part 1: permission is asked once, after a helpful moment, and never after a refusal', () => {
    const base = { os: 'undetermined', asked: 'never_asked', helpful: false } as const;
    expect(planPermission(base).action).toBe('none');
    expect(planPermission({ ...base, helpful: true }).action).toBe('explain_then_ask');
    expect(planPermission({ ...base, asked: 'asked', helpful: true }).action).toBe('none');
    expect(planPermission({ ...base, os: 'denied', asked: 'asked', helpful: true }).action).toBe(
      'show_how_to_enable',
    );
    expect(planPermission({ ...base, os: 'granted' }).action).toBe('register');
  });

  it('T-935 part 1: the badge is the open needs-you count and the token is re-sent only when it changes', () => {
    expect(badgeCount(0)).toBe(0);
    expect(badgeCount(-3)).toBe(0);
    expect(badgeCount(4.9)).toBe(4);
    expect(badgeCount(400)).toBe(99);
    expect(needsRegister(null, 'a')).toBe(true);
    expect(needsRegister('a', 'a')).toBe(false);
    expect(needsRegister('a', null)).toBe(false);
  });
});
