import { describe, expect, it } from 'vitest';
import { bootstrap, bootstrapStatements, MIGRATOR_LOGIN } from './db-bootstrap.js';

describe('db-bootstrap (T-702)', () => {
  it('creates the migrator login with IAM only, never a password or superuser', () => {
    const sql = bootstrapStatements('autopilot').join('\n');
    expect(sql).toContain(`CREATE ROLE ${MIGRATOR_LOGIN} LOGIN NOSUPERUSER`);
    expect(sql).toContain(`GRANT rds_iam TO ${MIGRATOR_LOGIN}`);
    expect(sql).not.toMatch(/PASSWORD/iu);
    expect(sql).not.toMatch(/\bSUPERUSER\b(?<!NOSUPERUSER)/u);
  });
  it('refuses a database name that is not a plain identifier', () => {
    expect(() => bootstrapStatements('a; DROP DATABASE x')).toThrow('plain identifier');
  });
  it('runs every statement in order', async () => {
    const ran: string[] = [];
    await bootstrap('autopilot', (s) => Promise.resolve(ran.push(s)));
    expect(ran).toEqual(bootstrapStatements('autopilot'));
  });
});
