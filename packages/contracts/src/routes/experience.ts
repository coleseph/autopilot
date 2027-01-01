import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';
import { MAX_RENDERED_RESUME_BYTES, ResumeFormat } from './review';

/**
 * Experience bank contracts (docs/design/T-203.md section 3.2). The import routes start and report
 * a resume import; nothing here carries resume text, so responses hold ids, codes and counts only.
 */

/** Mirrors packages/db RESUME_IMPORT_STATUSES; a db unit test keeps the two equal. */
export const ResumeImportStatus = z.enum([
  'queued',
  'extracting',
  'parsing',
  'merging',
  'review',
  'done',
  'failed',
]);
export type ResumeImportStatus = z.infer<typeof ResumeImportStatus>;

/** Closed error enum (section 3.3); mirrors packages/db RESUME_IMPORT_ERRORS. */
export const ResumeImportError = z.enum([
  'file_not_ready',
  'unsupported_file',
  'extraction_failed',
  'extraction_timeout',
  'encrypted_pdf',
  'scanned_pdf_no_text',
  'xml_entity_rejected',
  'empty_text',
  'too_long',
  'parse_failed',
  'parse_unusable',
  'budget_exceeded',
]);
export type ResumeImportError = z.infer<typeof ResumeImportError>;

export const ResumeNameCheck = z.enum(['match', 'mismatch', 'not_found']);

/** Counts only (section 2.1); `duplicate_of` is the earlier import's id when the text was already imported. */
export const ResumeImportStats = z.object({
  roles: z.number().int().optional(),
  facts: z.number().int().optional(),
  facts_dropped: z.number().int().optional(),
  facts_rewritten: z.number().int().optional(),
  merged: z.number().int().optional(),
  new: z.number().int().optional(),
  duplicate_of: Id.optional(),
});

export const ResumeImport = z.object({
  id: Id,
  fileId: Id.nullable(),
  status: ResumeImportStatus,
  errorCode: ResumeImportError.nullable(),
  nameCheck: ResumeNameCheck.nullable(),
  stats: ResumeImportStats.nullable(),
  createdAt: z.iso.datetime(),
});
export type ResumeImport = z.infer<typeof ResumeImport>;

export const experienceImportsCreate = defineContract({
  id: 'experience.importsCreate',
  method: 'POST',
  path: '/v1/experience/imports',
  body: strict({ fileId: Id }),
  response: ResumeImport,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
  // Each new import ends in one model call; the per-user LLM bucket bounds it.
  rateLimit: 'llm',
});

export const experienceImportsGet = defineContract({
  id: 'experience.importsGet',
  method: 'GET',
  path: '/v1/experience/imports/:importId',
  params: strict({ importId: Id }),
  response: ResumeImport,
  auth: withMobile({
    kind: 'owner',
    audiences: ['web'],
    resource: 'resume_import',
    idParam: 'importId',
  }),
});

// ---------------------------------------------------------------- bank (part 5)

const Origin = z.enum(['resume', 'user']);
const ItemKind = z.enum(['role', 'education', 'volunteer', 'project']);
const Precision = z.enum(['year', 'month']);
/** Year or year-month as the user knows it; stored as the first day of that period. */
const DateInput = strict({
  date: z.iso.date(),
  precision: Precision,
});
const FactText = z.string().trim().min(3).max(500);

/**
 * T-741 D11: every saved text goes through the screen. `cut` and `unsure` answer 400
 * `invalid_request` with the detail code `screen_cut` or `screen_unsure` (the message of the
 * second is the one fixed question); neither says what was found. The page then offers
 * `experience.screen` for the text without the cut part, or sends the same body again with
 * `aboutWork: true`, which saves an unsure text with a mark and never a cut one.
 */
const AboutWork = z.literal(true).optional();
const Metric = strict({
  value: z.number(),
  unit: z.string().trim().min(1).max(40),
});
const Tools = z.array(z.string().trim().min(1).max(60)).max(30);

export const ExperienceFact = z.object({
  id: Id,
  itemId: Id.nullable(),
  text: z.string(),
  metric: z.object({ value: z.number(), unit: z.string() }).nullable(),
  tools: z.array(z.string()),
  origin: Origin,
  verified: z.boolean(),
  neverUse: z.boolean(),
  isPublic: z.boolean(),
  /** From the latest import and not yet verified: the review screen highlights it. */
  isNew: z.boolean(),
  /** The user changed the text after import; it is their claim, not resume-backed. */
  userEdited: z.boolean(),
  /** A span into the resume exists, so `GET .../source` can show it. */
  hasSource: z.boolean(),
});
export type ExperienceFact = z.infer<typeof ExperienceFact>;

export const ExperienceItem = z.object({
  id: Id,
  kind: ItemKind,
  origin: Origin,
  employer: z.string().nullable(),
  title: z.string(),
  location: z.string().nullable(),
  employmentType: z.string().nullable(),
  start: z.object({ date: z.iso.date(), precision: Precision }).nullable(),
  end: z.object({ date: z.iso.date(), precision: Precision }).nullable(),
  isCurrent: z.boolean(),
  facts: z.array(ExperienceFact),
});
export type ExperienceItem = z.infer<typeof ExperienceItem>;

export const ExperienceBank = z.object({
  items: z.array(ExperienceItem),
  /** Facts not under any item (manual facts, project bullets). */
  otherFacts: z.array(ExperienceFact),
  projects: z.array(
    z.object({
      id: Id,
      name: z.string(),
      description: z.string().nullable(),
      url: z.string().nullable(),
      factIds: z.array(Id),
      isPublic: z.boolean(),
    }),
  ),
  skills: z.array(
    z.object({
      id: Id,
      name: z.string(),
      level: z.string().nullable(),
      years: z.number().nullable(),
    }),
  ),
  latestImportId: Id.nullable(),
});
export type ExperienceBank = z.infer<typeof ExperienceBank>;

const WEB_AUTH: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const factOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'experience_fact',
  idParam: 'factId',
};
const itemOwner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'experience_item',
  idParam: 'itemId',
};
const FactParams = strict({ factId: Id });
const ItemParams = strict({ itemId: Id });

export const experienceGet = defineContract({
  id: 'experience.get',
  method: 'GET',
  path: '/v1/experience',
  response: ExperienceBank,
  auth: withMobile(WEB_AUTH),
});

export const experienceFactSource = defineContract({
  id: 'experience.factSource',
  method: 'GET',
  path: '/v1/experience/facts/:factId/source',
  params: FactParams,
  /**
   * The located span and up to 200 characters either side, decrypted for the owner only, while the
   * import's text is staged (24 hours, ADR-0026 amendment). Afterwards `expired`: the fact keeps
   * its id and provenance, and the UI can say why the text is gone.
   */
  response: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('available'),
      importId: Id,
      before: z.string(),
      quote: z.string(),
      after: z.string(),
    }),
    z.object({ status: z.literal('expired'), importId: Id }),
  ]),
  auth: withMobile(factOwner),
  // Opens the import's staging key (KMS) before decrypting: no I/O inside the request transaction.
  externalIo: true,
});

export const experienceFactUpdate = defineContract({
  id: 'experience.factUpdate',
  method: 'PATCH',
  path: '/v1/experience/facts/:factId',
  params: FactParams,
  body: strict({
    text: FactText.optional(),
    aboutWork: AboutWork,
    neverUse: z.boolean().optional(),
    verified: z.boolean().optional(),
    isPublic: z.boolean().optional(),
  }).refine((b) => Object.keys(b).length > 0, { error: 'empty patch' }),
  response: ExperienceFact,
  auth: withMobile(factOwner),
});

export const experienceFactDelete = defineContract({
  id: 'experience.factDelete',
  method: 'DELETE',
  path: '/v1/experience/facts/:factId',
  params: FactParams,
  response: z.object({ deleted: z.literal(true) }),
  auth: withMobile(factOwner),
});

export const experienceFactCreate = defineContract({
  id: 'experience.factCreate',
  method: 'POST',
  path: '/v1/experience/facts',
  body: strict({
    itemId: Id.nullable(),
    text: FactText,
    aboutWork: AboutWork,
    metric: Metric.nullable().optional(),
    tools: Tools.optional(),
  }),
  response: ExperienceFact,
  auth: withMobile(WEB_AUTH),
});

const ItemBody = {
  aboutWork: AboutWork,
  kind: ItemKind.optional(),
  employer: z.string().trim().min(1).max(200).nullable().optional(),
  location: z.string().trim().min(1).max(200).nullable().optional(),
  employmentType: z.string().trim().min(1).max(60).nullable().optional(),
  start: DateInput.nullable().optional(),
  end: DateInput.nullable().optional(),
  isCurrent: z.boolean().optional(),
};
const ItemTitle = z.string().trim().min(1).max(200);

export const experienceItemCreate = defineContract({
  id: 'experience.itemCreate',
  method: 'POST',
  path: '/v1/experience/items',
  body: strict({ ...ItemBody, title: ItemTitle }),
  response: ExperienceItem,
  auth: withMobile(WEB_AUTH),
});

export const experienceItemUpdate = defineContract({
  id: 'experience.itemUpdate',
  method: 'PATCH',
  path: '/v1/experience/items/:itemId',
  params: ItemParams,
  body: strict({ ...ItemBody, title: ItemTitle.optional() }).refine(
    (b) => Object.keys(b).length > 0,
    { error: 'empty patch' },
  ),
  response: ExperienceItem,
  auth: withMobile(itemOwner),
});

export const experienceItemDelete = defineContract({
  id: 'experience.itemDelete',
  method: 'DELETE',
  path: '/v1/experience/items/:itemId',
  params: ItemParams,
  response: z.object({ deleted: z.literal(true) }),
  auth: withMobile(itemOwner),
});

/**
 * The first resume, put together by code from the person's confirmed facts (T-741 part 2,
 * docs/design/T-741.md D9). Each line is one fact's text with that fact's id. `leftOut` lists the
 * facts that did not become a line and the reason code, never their text.
 */
export const FirstResume = z.object({
  sections: z.array(
    z.object({
      itemId: Id,
      kind: ItemKind,
      title: z.string(),
      employer: z.string().nullable(),
      startDate: z.iso.date().nullable(),
      endDate: z.iso.date().nullable(),
      isCurrent: z.boolean(),
      lines: z.array(z.object({ factId: Id, text: z.string() })),
    }),
  ),
  skills: z.array(z.string()),
  leftOut: z.array(z.object({ factId: Id, code: z.string() })),
});
export type FirstResume = z.infer<typeof FirstResume>;

export const experienceResumeGet = defineContract({
  id: 'experience.resumeGet',
  method: 'GET',
  path: '/v1/experience/resume',
  response: FirstResume,
  auth: WEB_AUTH,
});

/**
 * The first resume as a PDF or Word file, rendered on request and not stored, so a deleted fact is
 * not still in a file of ours. 409 `no_confirmed_facts` when no fact is confirmed, 409
 * `name_missing` when the account has no name to put at the top.
 */
export const experienceResumeFile = defineContract({
  id: 'experience.resumeFile',
  method: 'GET',
  path: '/v1/experience/resume/file',
  query: strict({ format: ResumeFormat }),
  response: z.object({
    filename: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(127),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive().max(MAX_RENDERED_RESUME_BYTES),
    contentBase64: z.base64(),
  }),
  auth: WEB_AUTH,
  rateLimit: 'render',
});
/** T-741 D11: the text without the part that the screen cut, for the page to offer. Stores and logs nothing. */
export const experienceScreen = defineContract({
  id: 'experience.screen',
  method: 'POST',
  path: '/v1/experience/screen',
  body: strict({ text: z.string().min(1).max(2000) }),
  response: z.object({ result: z.enum(['clean', 'cut', 'unsure']), text: z.string() }),
  auth: WEB_AUTH,
});
