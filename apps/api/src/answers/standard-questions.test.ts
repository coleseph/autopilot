import { intentByKey } from '@autopilot/intents';
import { describe, expect, it } from 'vitest';
import { validateStandard } from './service';

/** The keys the Answers screen offers (packages/app-client/src/answers/view.ts, STANDARD_QUESTIONS). */
const OFFERED = {
  first_name: 'text',
  last_name: 'text',
  phone: 'phone',
  current_location: 'text',
  work_authorization: 'yes_no',
  sponsorship_required: 'yes_no',
  start_date: 'date',
} as const;

describe('standard questions the Answers screen offers', () => {
  it.each(Object.entries(OFFERED))('%s is in the catalog, not S3, and takes %s', (key, type) => {
    const intent = intentByKey(key);
    expect(intent?.sensitivity).not.toBe('S3');
    expect(intent?.answerType).toBe(type);
    expect(() => {
      validateStandard(
        { id: 'i', key, label: key, answerType: type, sensitivity: 'S1' },
        type === 'yes_no' ? 'yes' : '2027-01-04',
      );
    }).not.toThrow();
  });
});
