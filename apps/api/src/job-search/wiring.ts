import type { KvStore } from '@autopilot/kv';
import { deriveSubkey } from '../auth/subkeys.js';
import { createCatalogService } from '../catalog/service.js';
import { createCurrentEmployerService } from '../current-employer/service.js';
import { createRoleMarkService } from '../role-marks/service.js';
import { createSavedSearchService } from '../saved-searches/service.js';
import { createJobSearchService } from './service.js';

/**
 * T-961 D7: the search cursor and the keyed hash of a search each get their own HKDF subkey of
 * the counter root key (CO-25: compose passes it, nothing here reads the environment).
 */
export function catalogAndSearch(rootKey: string, kv: KvStore) {
  return {
    catalog: createCatalogService(),
    // T-998: wired here so compose.ts stays under its line limit.
    currentEmployer: createCurrentEmployerService(),
    roleMarks: createRoleMarkService(),
    savedSearches: createSavedSearchService(),
    jobSearch: createJobSearchService(
      {
        cursor: deriveSubkey(rootKey, 'autopilot/job-search-cursor/v1'),
        filter: deriveSubkey(rootKey, 'autopilot/job-search-filter/v1'),
      },
      undefined,
      kv,
    ),
  };
}
