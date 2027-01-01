/**
 * What the start page's reader counts (T-866 D7). A count has no guest id, no trace id and no text:
 * only the way a message was read and whether a title was found. There is no list of words that were
 * not understood, because it would also be a table of what the screen missed.
 */
import { defineCounter } from '@autopilot/observability';

export const startRead = defineCounter({
  name: 'start.read',
  description: 'Typed messages read on the start page, by how',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['rules', 'model', 'rules_after_error', 'nothing'],
});

export const startTitle = defineCounter({
  name: 'start.title',
  description: 'Typed messages on the start page, by what became of their title',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['fact', 'choice', 'none'],
});
