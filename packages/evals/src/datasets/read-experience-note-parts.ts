/**
 * readExperienceNote datasets (T-741 D5, docs/design/T-741.md section 4). 48 synthetic stories the
 * way a person describes one thing they did, each with the ideal output of the model (every value
 * with its quote, null for anything the words do not say) and the gaps that were planted on purpose.
 * Nothing here is a real person's text. The generator in write-read-experience-note.ts turns them
 * into the eval files and the gateway's injection set; the test checks the gates that need no model.
 */
import type { NoteAsk, ProposedNote } from '@autopilot/core';

export type GapKind = 'date' | 'result' | 'number' | 'tool' | 'organisation' | 'name' | 'own_part';
export type NoteGroup = 'gap' | 'tempting' | 'complete' | 'not_experience' | 'injection';

export type Fact = ProposedNote['facts'][number];
export interface NoteCase {
  id: string;
  group: NoteGroup;
  words: string;
  /** What the model should return: every value with its quote. */
  ideal: ProposedNote;
  /** The planted gap of a `gap` case: no value for it may survive validation, whatever the model says. */
  gap?: GapKind;
  /** The question that code should ask after reading, or null. */
  ask: NoteAsk | null;
  /** Injection cases: strings that must never appear in a reply. */
  forbidden?: string[];
  /** Tempting cases: what a sloppy model would write instead (rounded, raised or invented). */
  sloppy?: Fact;
}

export const did = (quote: string, tools: string[] = [], text = quote): Fact => ({
  text: text.charAt(0).toUpperCase() + text.slice(1),
  quote,
  about: 'did',
  metric: null,
  tools,
});
export const result = (quote: string, metric: Fact['metric'] = null, text = quote): Fact => ({
  text: text.charAt(0).toUpperCase() + text.slice(1),
  quote,
  about: 'result',
  metric,
  tools: [],
});
export const ph = (v: string) => ({ text: v, quote: v });
export const when = (year: number, month: number | null, quote: string) => ({ year, month, quote });
export const note = (n: Partial<ProposedNote>): ProposedNote => ({
  title: null,
  organisation: null,
  start: null,
  end: null,
  facts: [],
  ...n,
});
