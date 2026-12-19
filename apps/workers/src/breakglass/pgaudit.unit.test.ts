import { describe, expect, it } from 'vitest';
import { parseAuditLine, splitCsv, tableOf, uuidsIn } from './pgaudit.js';

const U1 = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a01';
const PREFIX =
  '2026-12-19 13:00:00 UTC:10.0.1.5(51234):autopilot_breakglass_login@autopilot:[812]:';
const line = (stmt: string, klass = 'READ', object = 'public.applications') =>
  `${PREFIX}LOG:  AUDIT: SESSION,1,1,${klass},SELECT,TABLE,${object},"${stmt.replaceAll('"', '""')}",<not logged>`;

describe('pgaudit line parser', () => {
  it('reads the user, class, object and statement', () => {
    expect(parseAuditLine(line(`select id from applications where user_id = '${U1}'`))).toEqual({
      dbUser: 'autopilot_breakglass_login',
      klass: 'READ',
      command: 'SELECT',
      objectType: 'TABLE',
      objectName: 'public.applications',
      statement: `select id from applications where user_id = '${U1}'`,
    });
  });

  it('keeps quoted commas and doubled quotes inside the statement', () => {
    const p = parseAuditLine(line('select "a,b", \'x\' from t'));
    expect(p?.statement).toBe('select "a,b", \'x\' from t');
  });

  it('refuses lines that are not session audit lines or are cut off', () => {
    expect(parseAuditLine(`${PREFIX}LOG:  connection authorized`)).toBeNull();
    expect(
      parseAuditLine(`${PREFIX}LOG:  AUDIT: OBJECT,1,1,READ,SELECT,TABLE,t,"s",<n>`),
    ).toBeNull();
    expect(
      parseAuditLine(`${PREFIX}LOG:  AUDIT: SESSION,1,1,READ,SELECT,TABLE,t,"unterminated`),
    ).toBeNull();
    expect(parseAuditLine(`${PREFIX}LOG:  AUDIT: SESSION,1,1,READ`)).toBeNull();
  });

  it('reads no user when the prefix has none', () => {
    expect(
      parseAuditLine('LOG:  AUDIT: SESSION,1,1,READ,SELECT,TABLE,public.t,"s",<n>')?.dbUser,
    ).toBeNull();
  });

  it('finds each uuid once, lower-cased', () => {
    expect(uuidsIn(`x = '${U1.toUpperCase()}' or y = '${U1}' or z = 'not-a-uuid'`)).toEqual([U1]);
    expect(uuidsIn('select 1')).toEqual([]);
  });

  it('splits csv and normalises table names', () => {
    expect(splitCsv('a,"b,c",""')).toEqual(['a', 'b,c', '']);
    expect(splitCsv('"open')).toBeNull();
    expect(tableOf('public.applications')).toBe('applications');
    expect(tableOf('"public"."Applications"')).toBe('applications');
    expect(tableOf('')).toBe('');
  });
});
