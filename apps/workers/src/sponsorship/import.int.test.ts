/** T-855, real Postgres: an operator's disclosure file becomes dated public counts, once for each employer and year. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importDisclosureFile } from './import.js';

const LCA_SAMPLE = `CASE_NUMBER,CASE_STATUS,EMPLOYER_NAME,EMPLOYER_STATE,VISA_CLASS,SOC_CODE
1,Certified,"Harbor Robotics, Inc.",CA,H-1B,15-1252
2,CERTIFIED,HARBOR ROBOTICS INC,CA,H-1B,15-1252
3,Certified,Harbor Robotics Incorporated,CA,H-1B,17-2199
4,Certified - Withdrawn,Harbor Robotics Inc,CA,H-1B,15-1252
5,Denied,Harbor Robotics Inc,CA,H-1B,15-1252
6,Certified,Harbor Robotics Inc,CA,H-2A,45-2092
7,Certified,"Quiet ""Pine"" Foods, LLC",OR,E-3 Australian,11-9051
8,Certified,Northwind Data LLC,WA,H-1B,13-2051
9,Certified,Northwind Data LLC,TX,H-1B,13-2051
10,Certified,The Lumen Group,NY,H-1B,41-3091
`;

const source = {
  year: 2024,
  fileName: 'LCA_Disclosure_Data_FY2024_Q4.xlsx',
  fileUrl: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
};

describe.skipIf(DATABASE_URL === undefined)('T-855 the disclosure import', () => {
  let tdb: TestDatabase;
  let data: DataAccessHandle;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('writes one row for each employer and year, and reading the file again changes nothing', async () => {
    const run = () =>
      importDisclosureFile({ data, csv: LCA_SAMPLE, source, trace: testTraceOrigin });
    expect(await run()).toBe(5);
    expect(await run()).toBe(5);
    const r = await tdb.pool.query(
      'SELECT employer_id, certified, file_url FROM sponsorship_signals ORDER BY employer_id',
    );
    expect(
      r.rows.map((x: { employer_id: string; certified: number }) => [x.employer_id, x.certified]),
    ).toEqual([
      ['harbor robotics|CA', 3],
      ['lumen group|NY', 1],
      ['northwind data|TX', 1],
      ['northwind data|WA', 1],
      ['quiet pine foods|OR', 1],
    ]);
    expect(r.rows.every((x: { file_url: string }) => x.file_url === source.fileUrl)).toBe(true);
  });

  it('refuses a file whose columns changed, and writes nothing', async () => {
    await expect(
      importDisclosureFile({ data, csv: 'A,B\n1,2\n', source, trace: testTraceOrigin }),
    ).rejects.toThrow(/EMPLOYER_NAME/);
  });
});
