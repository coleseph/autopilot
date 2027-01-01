/**
 * T-855: reads one of the US Department of Labor's disclosure files into dated employer counts. An operator
 * runs it with a file they downloaded (the sandbox and the workers never fetch dol.gov on their own), so the
 * source, year and link are theirs to state. It writes public counts only and touches no person's data.
 */
import { aggregateDisclosure, readDisclosureCsv, type DisclosureSource } from '@autopilot/core';
import type { TraceOrigin } from '@autopilot/contracts';
import { importSignals, type DataAccess } from '@autopilot/db';

const BATCH = 500;

/** Returns how many employer rows were written. Throws when the file's columns are not the expected ones. */
export async function importDisclosureFile(deps: {
  readonly data: Pick<DataAccess, 'withSystemTx'>;
  readonly csv: string;
  readonly source: DisclosureSource;
  readonly trace: () => TraceOrigin;
}): Promise<number> {
  const signals = aggregateDisclosure(readDisclosureCsv(deps.csv), deps.source);
  for (let i = 0; i < signals.length; i += BATCH) {
    const rows = signals.slice(i, i + BATCH).map((s) => ({
      employerId: s.id,
      employerKey: s.key,
      name: s.name,
      year: s.year,
      certified: s.certified,
      kinds: s.kinds,
      fileName: s.fileName,
      fileUrl: s.fileUrl,
    }));
    await deps.data.withSystemTx(
      { scope: 'sponsorship_import', reason: 'read a disclosure file', trace: deps.trace() },
      (tx) => importSignals(tx, rows),
    );
  }
  return signals.length;
}
