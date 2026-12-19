/**
 * Portfolio site model (T-605). The site is rendered from this structured, validated input only:
 * there is no free-form HTML, CSS or script anywhere in it (TM-SIT-01). Content reaches it
 * through `selectPublicContent`, which keeps only what the user marked public.
 */
import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);

export const THEMES = ['clean', 'dark', 'serif'] as const;
export type ThemeName = (typeof THEMES)[number];

export const LINK_KINDS = ['github', 'linkedin', 'website', 'email_contact'] as const;

export const SiteLinkSchema = z
  .object({ kind: z.enum(LINK_KINDS), label: text(60).optional(), url: z.string().max(2048) })
  .strict();

export const SiteRoleSchema = z
  .object({
    title: text(200),
    employer: text(200).optional(),
    period: text(60).optional(),
    highlights: z.array(text(600)).max(12),
  })
  .strict();

export const SiteProjectSchema = z
  .object({
    name: text(120),
    description: text(1_200).optional(),
    url: z.string().max(2048).optional(),
  })
  .strict();

export const SiteInputSchema = z
  .object({
    name: text(100),
    headline: text(160).optional(),
    summary: text(1_000).optional(),
    theme: z.enum(THEMES).default('clean'),
    links: z.array(SiteLinkSchema).max(8).default([]),
    roles: z.array(SiteRoleSchema).max(20).default([]),
    projects: z.array(SiteProjectSchema).max(20).default([]),
    /** Public pages are not indexed unless the user opts in. */
    indexable: z.boolean().default(false),
  })
  .strict();
export type SiteInput = z.infer<typeof SiteInputSchema>;
export type SiteLink = z.infer<typeof SiteLinkSchema>;
