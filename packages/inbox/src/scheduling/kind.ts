/**
 * Suggests the kind of an interview from what the invitation says (T-845). Deterministic phrases
 * only, no model: the text is read in memory and only the kind leaves. Specific kinds are tried
 * before general ones, so "technical phone screen" is a technical interview and a "one-way video
 * interview with a recruiter" is a recorded video. No match means no suggestion. The person can
 * always change the kind.
 */
import type { InterviewKind } from '@autopilot/contracts';

const RULES: readonly (readonly [InterviewKind, RegExp])[] = [
  [
    'one_way_video',
    /\bone[- ]way\b|\brecorded (video )?(interview|answers?|responses?)\b|\brecord (your|a) (video )?(answers?|responses?)\b|\bhirevue\b|\bspark ?hire\b|\bvidcruiter\b|\bon-demand (video )?interview\b|\basynchronous video\b/i,
  ],
  [
    'ai_interviewer',
    /\bai[- ](led|powered|driven|conducted|based)? ?(interview|interviewer|assistant|recruiter)\b|\bai interview(er)?\b|\bvirtual (ai )?interviewer\b|\bconversational ai\b|\binterview with (our )?ai\b/i,
  ],
  [
    'take_home',
    /\btake[- ]home\b|\bhome ?work (assignment|task|project)\b|\bwork sample\b|\bcomplete (the|this|a) (assignment|project|exercise) (on your own|at home)\b|\bsubmit (it|your (work|solution|assignment)) (within|by)\b/i,
  ],
  [
    'online_assessment',
    /\bonline assessment\b|\bassessment link\b|\bcomplete (the|this|an?) (online )?(assessment|test)\b|\bcodility\b|\bhackerrank\b|\bcodesignal\b|\bpymetrics\b|\bcognitive (test|assessment)\b|\bskills (test|assessment)\b|\bwatson\b|\btestgorilla\b/i,
  ],
  [
    'system_design',
    /\bsystem design\b|\barchitecture (round|interview|discussion)\b|\bdesign (round|interview) for\b/i,
  ],
  [
    'coding',
    /\blive coding\b|\bcoding (interview|round|session|exercise|challenge)\b|\bcoderpad\b|\bpair programming\b|\balgorithms? (round|interview)\b/i,
  ],
  [
    'case',
    /\bcase (interview|study interview|round)\b|\bbusiness case\b|\bguesstimate\b|\bmarket sizing\b/i,
  ],
  [
    'panel',
    /\bpanel (interview|of)\b|\bmeet (with )?(the|our) (team|panel)\b|\binterview(ing)? with (a )?panel\b/i,
  ],
  [
    'onsite',
    /\bon-?site\b|\bfinal round\b|\bvirtual on-?site\b|\binterview loop\b|\bfull[- ]day\b|\bsuper ?day\b/i,
  ],
  [
    'technical',
    /\btechnical (interview|screen|phone screen|round|discussion|conversation)\b|\btech screen\b/i,
  ],
  [
    'hiring_manager',
    /\bhiring manager\b|\bmeet (with )?(your|the) (future )?(manager|team lead)\b/i,
  ],
  [
    'recruiter_screen',
    /\brecruiter (screen|call|chat)\b|\bphone screen\b|\bintro(ductory)? (call|chat|conversation)\b|\binitial (call|conversation|screen|chat)\b|\bget to know you\b|\bquick (call|chat)\b/i,
  ],
];

const MAX_CHARS = 20_000;

export function suggestKind(subject: string, text: string): InterviewKind | null {
  const hay = `${subject}\n${text}`.slice(0, MAX_CHARS);
  for (const [kind, re] of RULES) if (re.test(hay)) return kind;
  return null;
}
