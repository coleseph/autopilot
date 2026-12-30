/** Attribution notices for the title catalog (T-201 AC3). Rendered by the web app's attribution page. */
import { DIRECTORY_ATTRIBUTION, DIRECTORY_ATTRIBUTION_TAG } from '@autopilot/contracts';
import { ONET_ATTRIBUTION, ONET_ATTRIBUTION_TAG, OVERLAY_ATTRIBUTION_TAG } from '@autopilot/db';

export interface AttributionNotice {
  readonly tag: string;
  readonly text: string;
  readonly licence: string;
  readonly url: string;
}

const NOTICES: readonly AttributionNotice[] = [
  {
    tag: ONET_ATTRIBUTION_TAG,
    text: ONET_ATTRIBUTION,
    licence: 'CC BY 4.0',
    url: 'https://www.onetcenter.org/license_db.html',
  },
  {
    tag: OVERLAY_ATTRIBUTION_TAG,
    text: 'Modern job titles, families and seniority levels curated by Autopilot.',
    licence: 'Autopilot',
    url: '',
  },
  {
    tag: DIRECTORY_ATTRIBUTION_TAG,
    text: DIRECTORY_ATTRIBUTION,
    licence: 'CC BY 4.0',
    url: 'https://datahub.io/lastroundai-hiring-data/lastroundai-hiring-data/ats-directory',
  },
];

/** Notices required for the given row attribution tags, in a stable order. */
export function attributionFor(tags: Iterable<string>): AttributionNotice[] {
  const wanted = new Set(tags);
  return NOTICES.filter((n) => wanted.has(n.tag));
}

/** Every notice, for the static attribution page. */
export function allAttributions(): readonly AttributionNotice[] {
  return NOTICES;
}
