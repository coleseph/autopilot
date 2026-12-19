/** Builds the full catalog rows (families, seniority levels, titles) in memory. Pure. */
import {
  familyByKey,
  familyNameForSoc,
  FAMILIES,
  otherFamilies,
  type FamilyScope,
} from './families.js';
import { normalizeTitle } from './normalize.js';
import { buildOverlay } from './overlay.js';
import { ONET_ATTRIBUTION_TAG, OVERLAY_ATTRIBUTION_TAG, type OnetTitle } from './onet.js';
import { SENIORITY_LEVELS, type SeniorityLevel } from './seniority.js';

export interface FamilyRow {
  readonly name: string;
  readonly track: FamilyScope;
}

export interface TitleRow {
  readonly title: string;
  readonly normalized: string;
  readonly onetCode: string | null;
  readonly familyName: string;
  readonly synonyms: readonly string[];
  readonly source: string;
  readonly attribution: string;
}

export interface CatalogPlan {
  readonly families: readonly FamilyRow[];
  readonly seniority: readonly SeniorityLevel[];
  readonly titles: readonly TitleRow[];
}

/** Overlay titles first (they win ties), then O*NET titles; unique per (normalized, source, code). */
export function buildCatalogPlan(onet: readonly OnetTitle[] = []): CatalogPlan {
  const families: FamilyRow[] = [
    ...FAMILIES.map((f) => ({ name: f.name, track: f.scope })),
    ...otherFamilies().map((f) => ({ name: f.name, track: 'other' as const })),
  ];
  const seen = new Set<string>();
  const titles: TitleRow[] = [];
  const add = (row: TitleRow) => {
    const key = `${row.normalized}|${row.source}|${row.onetCode ?? ''}`;
    if (row.normalized === '' || seen.has(key)) return;
    seen.add(key);
    titles.push(row);
  };
  for (const o of buildOverlay()) {
    add({
      title: o.title,
      normalized: normalizeTitle(o.title),
      onetCode: null,
      familyName: familyByKey(o.familyKey).name,
      synonyms: o.synonyms,
      source: o.source,
      attribution: OVERLAY_ATTRIBUTION_TAG,
    });
  }
  for (const t of onet) {
    add({
      title: t.title,
      normalized: normalizeTitle(t.title),
      onetCode: t.code,
      familyName: familyNameForSoc(t.code),
      synonyms: [],
      source: t.kind,
      attribution: ONET_ATTRIBUTION_TAG,
    });
  }
  return { families, seniority: SENIORITY_LEVELS, titles };
}
