/**
 * Reads the needs-you answer form (T-410) into the resolve body. T-956: "use for every employer"
 * goes with a saved answer only; the API refuses it otherwise.
 */
import type { ResolveInput } from '@autopilot/app-client/needs-you';

const MAX_ANSWER = 4000;

export function answerFromForm(answer: string, save: string, everywhere: string): ResolveInput {
  const saved = save === 'save';
  return {
    action: 'answer',
    text: answer.slice(0, MAX_ANSWER),
    save: saved,
    ...(saved && everywhere === 'yes' ? { reuseEverywhere: true } : {}),
  };
}
