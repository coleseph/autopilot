/**
 * What the queue stores from an interview-request email (T-506): the first verified scheduling
 * link and the reply-by time. The link is kept only when the sender passed authentication, so a
 * spoofed message cannot plant a link in the queue; the user can still open the email itself.
 */
import { endOfDayInZone } from '@autopilot/contracts';
import { extractDeadline, extractSchedulingLinks, type SchedulingProvider } from './extract.js';

export interface InterviewFacts {
  readonly schedulingUrl: string | null;
  readonly provider: SchedulingProvider | null;
  readonly senderVerified: boolean;
  readonly replyBy: Date | null;
}

export function interviewFacts(
  text: string,
  senderAuthenticated: boolean,
  receivedAt: Date,
  /** The person's IANA zone (T-847): a reply-by day ends at its last second there. Null means UTC. */
  zone: string | null = null,
): InterviewFacts {
  const link = senderAuthenticated ? (extractSchedulingLinks(text)[0] ?? null) : null;
  const day = extractDeadline(text, receivedAt, zone);
  return {
    schedulingUrl: link?.url ?? null,
    provider: link?.provider ?? null,
    senderVerified: senderAuthenticated,
    replyBy: day === null ? null : endOfDayInZone(day, zone),
  };
}
