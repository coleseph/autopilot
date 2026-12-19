/**
 * Content agent plan (T-606, ADR-0015, ADR-0011). Turns the user's verified public facts into one
 * post draft for them to review. The plan can only produce a draft: publishing happens by the user
 * copying the text (LinkedIn) or exporting the Markdown (blog). It uses no social API, because
 * `linkedin_share` stays disabled until the member-share consent and token storage exist; the
 * channel is always `copy`. Every draft cites fact ids and passes `checkPostProvenance` first.
 */
import { draftPost, type Gateway } from '@autopilot/llm-gateway';
import type { AgentPlan, AgentStep } from '../runner.js';
import type { FactRow, PostFact } from './facts.js';
import { eligiblePostFacts } from './facts.js';
import { checkPostProvenance, type Platform } from './provenance.js';

export interface ContentDeps {
  readonly gateway: Gateway;
  /** The user's facts and banned phrases; reads run inside the caller's user-scoped transaction. */
  readonly loadFacts: (userId: string) => Promise<readonly FactRow[]>;
  readonly loadBannedPhrases: (userId: string) => Promise<readonly string[]>;
}

export interface ContentRequest {
  readonly platform: Platform;
  /** What the user wants the post about, in their words. */
  readonly angle: string;
}

export const MIN_FACTS = 2;

export function contentPlan(request: ContentRequest, deps: ContentDeps): AgentPlan {
  let facts: PostFact[] = [];
  let banned: readonly string[] = [];

  const select: AgentStep = {
    name: 'select_facts',
    async run(ctx) {
      facts = eligiblePostFacts(await deps.loadFacts(ctx.userId));
      banned = await deps.loadBannedPhrases(ctx.userId);
      if (facts.length < MIN_FACTS) throw new Error('not_enough_public_facts');
      return { costMicros: 0 };
    },
  };

  const draft: AgentStep = {
    name: 'draft_post',
    async run(ctx) {
      const result = await deps.gateway.run(
        draftPost,
        { userId: ctx.userId },
        { platform: request.platform, angle: request.angle, facts, bannedPhrases: banned },
      );
      const problems = checkPostProvenance(result.output, request.platform, facts, banned);
      if (problems.length > 0) throw new Error(`post_rejected:${problems.join(',')}`);
      const body =
        result.output.title === null
          ? result.output.body
          : `${result.output.title}\n\n${result.output.body}`;
      return {
        costMicros: result.costUsdMicros,
        drafts: [
          {
            kind: 'post',
            channel: 'copy',
            recipientName: null,
            recipientEmail: null,
            subject: request.platform === 'blog' ? result.output.title : null,
            body: request.platform === 'blog' ? result.output.body : body,
            factIds: [...new Set(result.output.factIds)],
          },
        ],
      };
    },
  };

  return { agentType: 'content', steps: [select, draft] };
}
