/**
 * The classifier's model for mail that comes to us (T-1013 section 3.3 step 6). Employers add
 * paragraphs on equal opportunity, health and origin. Those sentences are cut before anything leaves
 * the process, and when the screen is unsure the model is not asked: the fixed rules decide alone.
 */
import type { EmailModel } from '../classifier/classify.js';

/** `screenStartText` of core (T-864). Passed in, because this package may not import core. */
export type Screen = (text: string) => {
  readonly result: 'clean' | 'cut' | 'unsure';
  readonly text: string;
};

class NotScreenedError extends Error {
  constructor() {
    super('the excerpt could not be screened');
    this.name = 'NotScreenedError';
  }
}

export function screenedModel(model: EmailModel, screen: Screen): EmailModel {
  return async (input) => {
    const subject = screen(input.subject);
    const body = screen(input.body);
    if (subject.result === 'unsure' || body.result === 'unsure') throw new NotScreenedError();
    return model({ ...input, subject: subject.text, body: body.text });
  };
}
