/**
 * The provenance context, built in one place (T-708 design section 5.1). The tailoring worker and
 * the review routes both check text against it, so how it is assembled must not drift: a document
 * the worker accepted must pass the same check when the user edits it, and an edit the server
 * accepts must be one the worker could have produced. Pure; the caller loads `ProvenanceInputs`
 * inside its own transaction (loadTailoringInputs).
 */
import { buildVoiceContext, resumeVoiceRules } from '../voice/context.js';
import type { StyleFeatures } from '../voice/style.js';
import { postingTermsFrom, type RequirementLike } from './terms.js';
import type { CitableFact, ProvenanceContext, SourceRole } from './types.js';

export interface ProvenanceInputs {
  readonly facts: readonly CitableFact[];
  readonly roles: readonly SourceRole[];
  readonly skills: readonly string[];
  readonly posting: { readonly requirements: readonly RequirementLike[] };
  readonly voice: {
    readonly styleFeatures: StyleFeatures | null;
    /** The user's own banned phrases; the global list is merged in here. */
    readonly bannedPhrases: readonly string[];
  };
}

export interface ProvenanceContextOptions {
  /**
   * Only these facts may be cited. The tailoring worker passes the facts it offered the model; a
   * user's edit may cite any of their citable facts, so the routes leave it out.
   */
  readonly offered?: ReadonlySet<string>;
}

export function buildProvenanceContext(
  inputs: ProvenanceInputs,
  opts: ProvenanceContextOptions = {},
): ProvenanceContext {
  const offered = opts.offered;
  return {
    facts: offered === undefined ? inputs.facts : inputs.facts.filter((f) => offered.has(f.id)),
    roles: inputs.roles,
    userSkills: inputs.skills,
    postingTerms: postingTermsFrom(inputs.posting.requirements),
    bannedPhrases: buildVoiceContext(inputs.voice.styleFeatures, inputs.voice.bannedPhrases)
      .bannedPhrases,
    voice: resumeVoiceRules(inputs.voice.styleFeatures),
  };
}
