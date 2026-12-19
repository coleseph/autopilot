/**
 * Client storage hygiene (T-005 TM-WEB-04). The app keeps no S2/S3 values in localStorage,
 * sessionStorage or IndexedDB; this is the one place that touches them, and logout calls it
 * to clear anything a library may have left behind.
 */
export interface ClientStores {
  readonly localStorage?: { clear(): void };
  readonly sessionStorage?: { clear(): void };
  readonly indexedDB?: {
    databases?: () => Promise<readonly { name?: string | undefined }[]>;
    deleteDatabase(name: string): unknown;
  };
  readonly caches?: { keys(): Promise<string[]>; delete(name: string): Promise<boolean> };
}

export async function clearClientCaches(stores: ClientStores): Promise<void> {
  stores.localStorage?.clear();
  stores.sessionStorage?.clear();
  const dbs = (await stores.indexedDB?.databases?.()) ?? [];
  for (const db of dbs) if (db.name) stores.indexedDB?.deleteDatabase(db.name);
  for (const name of (await stores.caches?.keys()) ?? []) await stores.caches?.delete(name);
}
