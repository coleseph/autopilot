/**
 * Greenhouse Job Board API connector (T-302, doc 02 R-1).
 *
 *   list:   GET boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
 *   detail: GET .../jobs/{id}?questions=true&pay_transparency=true
 *
 * The detail call returns the full application form (FormSchema, captured with no
 * browser) and the pay ranges. GET needs no key. Applying needs the employer's own
 * key, so submission is never done through this API (the extension fills the form).
 */
import { z } from 'zod';
import { LIST_MAX_BYTES } from '../core/fetcher.js';
import { readLargeList } from '../core/large-lists.js';
import type {
  BoardRef,
  DiscoveryClient,
  ListResult,
  NormalizedJob,
  RawPosting,
  SourceConnector,
} from '../core/connector.js';
import type { DetailRef, PostingDetail } from '../core/detail.js';
import {
  assertSlug,
  defined,
  getJson,
  jsonBody,
  parseDate,
  publicApiTerms,
  readEntries,
  rejectedPart,
  remoteFromText,
  validators,
} from './common.js';
import {
  buildFormSchema,
  isSensitiveCategory,
  type FormField,
  type FormSchema,
} from './form-schema.js';
import { htmlToText } from './html.js';

export const GREENHOUSE_SOURCE = 'greenhouse_api';
const HOST = 'https://boards-api.greenhouse.io';

const Id = z.union([z.number().int(), z.string().min(1)]).transform(String);

const ListJob = z.looseObject({
  id: Id,
  title: z.string().min(1),
  absolute_url: z.string(),
  location: z.looseObject({ name: z.string().nullish() }).nullish(),
  updated_at: z.string().nullish(),
  first_published: z.string().nullish(),
  content: z.string().nullish(),
});
const ListBody = z.looseObject({ jobs: z.array(z.unknown()) });

const Option = z.looseObject({ label: z.string(), value: z.union([z.string(), z.number()]) });
const FormFieldRaw = z.looseObject({
  name: z.string().min(1),
  type: z.string(),
  values: z.array(Option).nullish(),
});
const Question = z.looseObject({
  label: z.string().nullish(),
  required: z.boolean().nullish(),
  fields: z.array(FormFieldRaw).default([]),
});
const Detail = z.looseObject({
  questions: z.array(Question).nullish(),
  location_questions: z.array(Question).nullish(),
  compliance: z
    .array(z.looseObject({ type: z.string().nullish(), questions: z.array(Question).nullish() }))
    .nullish(),
  demographic_questions: z
    .looseObject({
      questions: z
        .array(
          z.looseObject({
            id: Id,
            label: z.string(),
            required: z.boolean().nullish(),
            type: z.string(),
            answer_options: z.array(z.looseObject({ id: Id, label: z.string() })).nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
  data_compliance: z
    .array(
      z.looseObject({
        type: z.string(),
        requires_consent: z.boolean().nullish(),
      }),
    )
    .nullish(),
  pay_input_ranges: z
    .array(
      z.looseObject({
        min_cents: z.number().nullish(),
        max_cents: z.number().nullish(),
        currency_type: z.string().nullish(),
      }),
    )
    .nullish(),
});

interface Payload {
  /** Board token, kept so the detail call needs no extra argument. */
  readonly slug: string;
  readonly job: z.infer<typeof ListJob>;
  readonly detail?: z.infer<typeof Detail>;
  /** The detail body as served, for the fill adapter's own (fuller) form conversion. */
  readonly raw?: unknown;
}

const FIELD_TYPES: Readonly<Record<string, FormField['type']>> = {
  input_text: 'text',
  textarea: 'textarea',
  input_file: 'file',
  input_hidden: 'hidden',
  multi_value_single_select: 'single_select',
  multi_value_multi_select: 'multi_select',
};

function payload(posting: RawPosting): Payload {
  return posting.payload as Payload;
}

function convertQuestions(
  questions: readonly z.infer<typeof Question>[],
  category: FormField['category'],
): FormField[] | null {
  const out: FormField[] = [];
  for (const q of questions) {
    for (const f of q.fields) {
      const type = FIELD_TYPES[f.type];
      if (type === undefined) return null; // unknown shape: the schema is incomplete
      out.push({
        name: f.name,
        label: q.label ?? f.name,
        type,
        required: q.required === true,
        category,
        sensitive: isSensitiveCategory(category),
        ...(f.values && f.values.length > 0
          ? { options: f.values.map((v) => ({ label: v.label, value: String(v.value) })) }
          : {}),
      });
    }
  }
  return out;
}

function toFormSchema(detail: z.infer<typeof Detail>): FormSchema | null {
  if (detail.questions === undefined || detail.questions === null) return null;
  const fields: FormField[] = [];
  const add = (part: FormField[] | null): boolean => {
    if (part === null) return false;
    fields.push(...part);
    return true;
  };
  if (!add(convertQuestions(detail.questions, 'standard'))) return null;
  if (!add(convertQuestions(detail.location_questions ?? [], 'location'))) return null;
  for (const c of detail.compliance ?? []) {
    const category = c.type === 'eeoc' ? 'eeo' : 'compliance';
    if (!add(convertQuestions(c.questions ?? [], category))) return null;
  }
  for (const q of detail.demographic_questions?.questions ?? []) {
    const type = FIELD_TYPES[q.type];
    if (type === undefined) return null;
    fields.push({
      name: `demographic_${q.id}`,
      label: q.label,
      type,
      required: q.required === true,
      category: 'demographic',
      sensitive: true,
      options: (q.answer_options ?? []).map((o) => ({ label: o.label, value: o.id })),
    });
  }
  for (const d of detail.data_compliance ?? []) {
    fields.push({
      name: `data_compliance_${d.type}`,
      label: `Data compliance (${d.type})`,
      type: 'boolean',
      required: d.requires_consent === true,
      category: 'data_consent',
      sensitive: false,
    });
  }
  return buildFormSchema('greenhouse', fields);
}

function pay(
  detail: z.infer<typeof Detail> | undefined,
): Pick<NormalizedJob, 'compMin' | 'compMax' | 'compCurrency'> {
  const ranges = (detail?.pay_input_ranges ?? []).filter(
    (r) => typeof r.min_cents === 'number' && typeof r.max_cents === 'number',
  );
  const currency = ranges[0]?.currency_type ?? undefined;
  if (ranges.length === 0 || currency === undefined || !/^[A-Z]{3}$/.test(currency)) return {};
  // Several ranges (by location or level) must share a currency to be combined.
  const same = ranges.filter((r) => r.currency_type === currency);
  return {
    compMin: Math.round(Math.min(...same.map((r) => r.min_cents ?? 0)) / 100),
    compMax: Math.round(Math.max(...same.map((r) => r.max_cents ?? 0)) / 100),
    compCurrency: currency,
  };
}

/** The pay of a detail as the queue stores it (T-821): the keys are absent when there is none. */
function detailPay(detail: z.infer<typeof Detail>): NonNullable<PostingDetail['pay']> {
  const { compMin, compMax, compCurrency } = pay(detail);
  return defined({ min: compMin, max: compMax, currency: compCurrency });
}

/** One detail call; null on a 404 or a 410. */
async function getDetail(
  ref: DetailRef,
  client: DiscoveryClient,
  signal: AbortSignal | undefined,
): Promise<{ detail: z.infer<typeof Detail>; raw: unknown } | null> {
  const url = `${HOST}/v1/boards/${assertSlug(ref.slug)}/jobs/${encodeURIComponent(ref.id)}?questions=true&pay_transparency=true`;
  const res = await client.fetch({ url, accept: 'application/json' }, signal);
  if (res.status === 404 || res.status === 410) return null;
  const raw = jsonBody(res, 'greenhouse detail');
  return { detail: Detail.parse(raw), raw };
}

export const greenhouseConnector: SourceConnector = {
  ats: 'greenhouse',
  mode: 'api',
  source: {
    key: GREENHOUSE_SOURCE,
    name: 'Greenhouse Job Board API',
    licenceNote:
      'Public read-only Job Board API, no key for GET (docs.greenhouse.io/job-board). Postings are the employer’s own public listings. The apply endpoint needs the employer’s key and is not used.',
    terms: publicApiTerms(GREENHOUSE_SOURCE),
  },

  async list(board: BoardRef, client: DiscoveryClient, signal?: AbortSignal): Promise<ListResult> {
    return readLargeList(client, signal, async (onLarge) => {
      const slug = assertSlug(board.slug);
      const res = await getJson(
        client,
        `${HOST}/v1/boards/${slug}/jobs?content=true`,
        'greenhouse list',
        board,
        signal,
        { maxBytes: LIST_MAX_BYTES, onLarge },
      );
      if (res.notModified) return { notModified: true, postings: [] };
      const { read, rejected } = readEntries(ListBody.parse(res.json).jobs, ListJob, 'id');
      return {
        notModified: false,
        ...rejectedPart(rejected),
        postings: read.map((job) => ({
          externalId: job.id,
          url: job.absolute_url,
          payload: { slug, job } satisfies Payload,
        })),
        ...validators(res),
      };
    });
  },

  async fetchDetail(posting, client, signal) {
    const { slug, job } = payload(posting);
    const got = await getDetail({ v: 1, slug, id: job.id }, client, signal);
    // The job can close between the list and the detail call; keep the list data.
    if (got === null) return posting;
    return { ...posting, payload: { slug, job, ...got } satisfies Payload };
  },

  detail: {
    adds: ['pay', 'form'],
    ref(posting): DetailRef {
      const { slug, job } = payload(posting);
      return { v: 1, slug: assertSlug(slug), id: job.id };
    },
    async fetch(ref, client, signal): Promise<PostingDetail | 'gone'> {
      const got = await getDetail(ref, client, signal);
      if (got === null) return 'gone';
      return { pay: detailPay(got.detail), form: { ats: 'greenhouse', json: got.raw } };
    },
  },

  normalize(posting): NormalizedJob {
    const { job, detail } = payload(posting);
    const location = job.location?.name ?? undefined;
    const remote = remoteFromText(location);
    const posted = parseDate(job.first_published ?? job.updated_at);
    return defined({
      externalId: job.id,
      canonicalUrl: job.absolute_url,
      applyUrl: job.absolute_url,
      title: job.title,
      location: location === undefined || location === '' ? undefined : location.slice(0, 300),
      remoteType: remote,
      ...pay(detail),
      descriptionText: job.content ? htmlToText(job.content) : undefined,
      postedAt: posted,
    });
  },

  postingUrl(posting) {
    const { slug, job } = payload(posting);
    return `https://boards.greenhouse.io/${assertSlug(slug)}/jobs/${encodeURIComponent(job.id)}`;
  },

  formSchema(posting) {
    const { detail } = payload(posting);
    return detail === undefined ? null : toFormSchema(detail);
  },

  formDetail(posting) {
    const { raw } = payload(posting);
    return raw === undefined ? null : { ats: 'greenhouse', json: raw };
  },
};
