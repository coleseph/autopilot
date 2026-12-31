/** Changes to the application form being edited (T-968 D2). Pure, so the builder only draws. */
import type { EmployerFormDraft } from '@autopilot/contracts/employer';
import type { CustomQuestion, CustomType } from './job-copy.js';

export type Question = EmployerFormDraft['questions'][number];
export const CHOICES: ReadonlySet<CustomType> = new Set<CustomType>(['single', 'multi']);

/** Question ids name the answers in every version, so a new one is random and never used again. */
const newId = (prefix: string): string => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export const libraryQuestion = (intent: string): Question => ({
  kind: 'library',
  id: newId('lib'),
  intent,
  required: true,
});

export const customQuestion = (type: CustomType): CustomQuestion => ({
  kind: 'custom',
  id: newId('own'),
  type,
  label: '',
  required: false,
  ...(CHOICES.has(type) ? { options: [] } : {}),
});

/** Another type keeps the wording and drops what the new type cannot have. */
export function withType(q: CustomQuestion, type: CustomType): CustomQuestion {
  const { options, min, max, ...rest } = q;
  return {
    ...rest,
    type,
    ...(CHOICES.has(type) ? { options: options ?? [] } : {}),
    ...(type === 'number'
      ? { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
      : {}),
  };
}

export function moved(questions: readonly Question[], from: number, by: -1 | 1): Question[] {
  const out = [...questions];
  const to = from + by;
  const [q] = out.splice(from, 1);
  if (q === undefined || to < 0 || to > out.length) return [...questions];
  out.splice(to, 0, q);
  return out;
}

/** One option a line; empty lines and repeats fall away, and an empty help text is no help text. */
export function cleaned(draft: EmployerFormDraft): EmployerFormDraft {
  return {
    ...draft,
    questions: draft.questions.map((q) => {
      if (q.kind === 'library') return q;
      const { help, options, ...rest } = q;
      const lines = options?.map((o) => o.trim()).filter((o) => o !== '');
      return {
        ...rest,
        ...(help === undefined || help.trim() === '' ? {} : { help }),
        ...(lines === undefined ? {} : { options: [...new Set(lines)] }),
      };
    }),
  };
}
