import { randomUUID } from 'node:crypto';
import type { Submission, Vendor } from './model.js';

const MAX_RECORDS = 1000;

/** In-memory record of every submission attempt, exposed to tests for assertions. */
export class SubmissionStore {
  private items: Submission[] = [];

  record(input: Omit<Submission, 'id' | 'receivedAt'>): Submission {
    const submission: Submission = {
      ...input,
      id: randomUUID(),
      receivedAt: new Date().toISOString(),
    };
    this.items.push(submission);
    if (this.items.length > MAX_RECORDS) this.items.shift();
    return submission;
  }

  list(filter: { vendor?: Vendor; variantId?: string } = {}): Submission[] {
    return this.items.filter(
      (s) =>
        (!filter.vendor || s.vendor === filter.vendor) &&
        (!filter.variantId || s.variantId === filter.variantId),
    );
  }

  clear(): void {
    this.items = [];
  }
}
