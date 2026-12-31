import { describe, expect, it, vi } from 'vitest';

const state = {
  stored: { answered: false, none: false, employers: [] as { name: string; answer: string }[] },
  audits: [] as { action: string; target: { id: string }; reason: string }[],
  replaced: [] as unknown[],
};
vi.mock('@autopilot/db', () => ({
  readEmployerAnswers: () => Promise.resolve(state.stored),
  replaceEmployerAnswers: (_tx: unknown, _u: string, next: unknown) => {
    state.replaced.push(next);
    return Promise.resolve();
  },
}));
vi.mock('@autopilot/observability', () => ({
  writeAudit: (_tx: unknown, row: { action: string; target: { id: string }; reason: string }) => {
    state.audits.push(row);
    return Promise.resolve();
  },
}));

const { createCurrentEmployerService } = await import('./service.js');
const svc = createCurrentEmployerService();
const body = (list: [string, 'never' | 'usual' | 'left'][], client: 'web' | 'ios' = 'web') => ({
  none: false,
  client,
  employers: list.map(([name, answer]) => ({ name, answer })),
});

describe('current employer service (T-998)', () => {
  it('T-998 AC 5: relaxing or dropping a never needs the step-up route, a tightening does not', async () => {
    state.stored = {
      answered: true,
      none: false,
      employers: [{ name: 'Acme Inc', answer: 'never' }],
    };
    await expect(svc.save({}, 'u', body([['Acme', 'usual']]), false)).rejects.toMatchObject({
      details: [{ code: 'needs_step_up_route' }],
    });
    await expect(
      svc.save({}, 'u', { none: true, employers: [], client: 'web' }, false),
    ).rejects.toThrow();
    await svc.save(
      {},
      'u',
      body([
        ['ACME inc.', 'never'],
        ['Other', 'never'],
      ]),
      false,
    );
    expect(state.audits.at(-1)?.action).toBe('employer_answers.set');
    await svc.save({}, 'u', body([['Other', 'never']], 'ios'), true);
    expect(state.audits.at(-1)).toMatchObject({
      action: 'employer_answers.loosen',
      reason: 'client_ios',
    });
  });

  it('T-998 AC 6: the audit target holds counts and never a name', async () => {
    state.stored = { answered: false, none: false, employers: [] };
    state.audits.length = 0;
    await svc.save(
      {},
      'u',
      body([
        ['Secret Corp', 'left'],
        ['Hush Ltd', 'usual'],
      ]),
      false,
    );
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0]?.target.id).toBe('never:0,usual:1,left:1');
    expect(JSON.stringify(state.audits).toLowerCase()).not.toMatch(/secret|hush/);
    await svc.save({}, 'u', { none: true, employers: [], client: 'web' }, false);
    expect(state.audits.at(-1)?.target.id).toBe('none:1');
  });

  it('refuses a duplicate or unnameable employer', async () => {
    state.stored = { answered: false, none: false, employers: [] };
    await expect(
      svc.save(
        {},
        'u',
        body([
          ['Initech', 'never'],
          ['initech inc', 'never'],
        ]),
        false,
      ),
    ).rejects.toThrow();
    await expect(svc.save({}, 'u', body([['!!!', 'never']]), false)).rejects.toThrow();
  });

  it('shows what is stored', async () => {
    state.stored = { answered: true, none: true, employers: [] };
    expect(await svc.view({}, 'u')).toEqual({ answered: true, none: true, employers: [] });
  });
});
