/** Composes the deterministic normalizers for one posting (T-306 section 3). Pure. */
import { normalizeComp, type NormalizedComp, type StructuredComp } from './comp.js';
import { storedDescription } from './description.js';
import { contentHashInput, descriptionHashInput } from './hash.js';
import {
  EMPTY_GEO,
  parseLocations,
  type GeoIndex,
  type JobLocation,
  type RemoteType,
} from './locations.js';
import { inferSeniority, type SeniorityKey } from './seniority.js';
import { cleanTitle, titleForCatalog } from './title.js';

export interface RawJob {
  readonly title: string;
  /** Location strings as the connector gave them; empty when it gave none. */
  readonly locations: readonly string[];
  readonly workplace?: RemoteType | null | undefined;
  readonly description?: string | null | undefined;
  readonly comp?: StructuredComp | undefined;
}

export interface NormalizedJobFields {
  readonly cleanedTitle: string;
  readonly normalizedTitle: string;
  /** Level-free title for the catalog search. */
  readonly catalogQuery: string;
  readonly seniority: SeniorityKey | null;
  readonly seniorityFromTitle: boolean;
  readonly locations: readonly JobLocation[];
  readonly remoteType: RemoteType | null;
  readonly comp: NormalizedComp | null;
  readonly descriptionText: string | null;
}

/** Hashes are set at upsert (upsertHashes) and read back by the worker, never recomputed here. */
export function normalizeJob(raw: RawJob, geo: GeoIndex = EMPTY_GEO): NormalizedJobFields {
  const cleaned = cleanTitle(raw.title);
  const normalizedTitle = cleaned.toLowerCase();
  const description = storedDescription(raw.description);
  const parsed = parseLocations(
    { raw: raw.locations, workplace: raw.workplace, title: raw.title, description },
    geo,
  );
  const comp = normalizeComp(raw.comp, description);
  const seniority = inferSeniority(raw.title);
  return {
    cleanedTitle: cleaned,
    normalizedTitle,
    catalogQuery: titleForCatalog(cleaned),
    seniority,
    seniorityFromTitle: seniority !== null,
    locations: parsed.locations,
    remoteType: parsed.remoteType,
    comp,
    descriptionText: description,
  };
}

/**
 * The hash used at upsert time, before any geocoding or model call. It depends only on raw
 * connector fields, so it is the same wherever it is computed.
 */
export function upsertHashes(
  raw: RawJob,
  sha256Hex: (text: string) => string,
): { normalizedTitle: string; descriptionHash: string; contentHash: string } {
  const normalizedTitle = cleanTitle(raw.title).toLowerCase();
  const description = storedDescription(raw.description);
  const descriptionHash = sha256Hex(descriptionHashInput(description));
  const comp = raw.comp;
  const contentHash = sha256Hex(
    contentHashInput(
      {
        normalizedTitle,
        locations: raw.locations,
        description,
        comp:
          comp === undefined || (comp.min === undefined && comp.max === undefined)
            ? null
            : { min: comp.min ?? null, max: comp.max ?? null, currency: comp.currency ?? null },
      },
      descriptionHash,
    ),
  );
  return { normalizedTitle, descriptionHash, contentHash };
}
