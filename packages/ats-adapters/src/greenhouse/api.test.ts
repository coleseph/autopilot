import { describe, expect, it } from 'vitest';
import { greenhouseApiToSchema, GreenhouseJobSchema } from './api.js';

const job = (questions: unknown[]) => GreenhouseJobSchema.parse({ id: 1, title: 'T', questions });

describe('greenhouse API schema', () => {
  it('maps question types to families and keeps no values', () => {
    const schema = greenhouseApiToSchema(
      job([
        {
          label: 'First Name',
          required: true,
          fields: [{ name: 'first_name', type: 'input_text', values: [] }],
        },
        {
          label: 'Resume/CV',
          required: true,
          fields: [
            { name: 'resume', type: 'input_file', values: [] },
            { name: 'resume_text', type: 'textarea', values: [] },
          ],
        },
        {
          label: 'Authorized?',
          required: true,
          fields: [
            {
              name: 'question_1',
              type: 'multi_value_single_select',
              values: [
                { label: 'Yes', value: 1 },
                { label: 'No', value: 0 },
              ],
            },
          ],
        },
        {
          label: 'Relocate',
          required: false,
          fields: [
            {
              name: 'question_2',
              type: 'multi_value_multi_select',
              values: [{ label: 'Yes', value: 1 }],
            },
          ],
        },
        {
          label: 'Odd',
          required: true,
          fields: [{ name: 'question_3', type: 'input_hidden_magic', values: [] }],
        },
      ]),
    );
    expect(schema.fields.map((f) => [f.key, f.family, f.answerType])).toEqual([
      ['first_name', 'text', 'text'],
      ['resume', 'file', 'file'],
      ['question_1', 'single', 'yes_no'],
      ['question_2', 'boolean', 'yes_no'],
      ['question_3', 'unsupported', 'text'],
    ]);
    expect(schema.fields[0]?.knownIntent).toBe('first_name');
  });

  it('marks EEO compliance questions S3 with exact intents', () => {
    const schema = greenhouseApiToSchema(
      GreenhouseJobSchema.parse({
        id: 1,
        title: 'T',
        compliance: [
          {
            type: 'eeoc',
            questions: [
              {
                label: 'Gender',
                required: false,
                fields: [
                  {
                    name: 'job_application[gender]',
                    type: 'multi_value_single_select',
                    values: [{ label: 'Female', value: 1 }],
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(schema.fields[0]).toMatchObject({
      section: 'eeoc',
      sensitivity: 'S3',
      knownIntent: 'eeo_gender',
    });
  });

  it('rejects a malformed response', () => {
    expect(() => GreenhouseJobSchema.parse({ id: 'x', title: 1 })).toThrow();
    expect(() => job([{ label: 'L', fields: [] }])).toThrow();
  });
});
