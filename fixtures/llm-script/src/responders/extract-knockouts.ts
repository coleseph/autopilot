/** extractKnockouts: sentences that match a knockout phrase, quoted as they appear. */
import type { ExtractKnockoutsOutput } from '@autopilot/llm-gateway';
import { bulletText, clip, str, type Input } from './util.js';

type Knockout = ExtractKnockoutsOutput['knockouts'][number];

const RULES: readonly (readonly [Knockout['kind'], RegExp, string | null])[] = [
  ['clearance', /\b(security clearance|top secret|ts\/sci)\b/i, 'security clearance'],
  ['citizenship', /\b(u\.?s\.? citizen\w*|citizenship)\b/i, 'US citizenship'],
  [
    'no_sponsorship',
    /\b(no|not|cannot|can't|unable)\b[^.]{0,30}\bsponsor\w*|without sponsorship/i,
    null,
  ],
  ['on_site', /\b(on-?site|in[- ]office|relocat\w+)\b/i, null],
  ['licence', /\b(driver'?s licen[cs]e|professional licen[cs]e)\b/i, null],
];

export function knockoutsOf(description: string): Knockout[] {
  const out: Knockout[] = [];
  const seen = new Set<string>();
  for (const raw of description.split(/(?<=[.!?])\s+|\n+/)) {
    const quote = clip(bulletText(raw) ?? raw, 400);
    if (quote.length < 3) continue;
    for (const [kind, re, detail] of RULES) {
      if (!re.test(quote) || seen.has(`${kind}|${quote}`)) continue;
      seen.add(`${kind}|${quote}`);
      out.push({
        kind,
        quote,
        detail,
        required: !/\b(preferred|nice to have|bonus)\b/i.test(quote),
      });
    }
  }
  return out.slice(0, 20);
}

export const extractKnockouts = (input: Input): ExtractKnockoutsOutput => ({
  knockouts: knockoutsOf(str(input, 'description')),
});
