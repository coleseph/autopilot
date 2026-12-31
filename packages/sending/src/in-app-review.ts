/** What the review screen needs to offer Send for a job in the app (T-969 D5). */
import { FormSchemaSchema } from '@autopilot/ats-core';
import { inAppRecipient, loadAutoApplication, type Tx } from '@autopilot/db';
import { certifiesApplication } from '@autopilot/intents';

export interface InAppReview {
  readonly formVersionId: string | null;
  readonly takingApplications: boolean;
  /** The certifying statements of the form, in full: the press of Send is the person's word for them. */
  readonly certifications: string[];
}

/** Null when the job is on another system. */
export async function loadInAppReview(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<InAppReview | null> {
  const recipient = await inAppRecipient(tx, applicationId);
  if (recipient === null) return null;
  const app = await loadAutoApplication(tx, userId, applicationId);
  const schema = FormSchemaSchema.safeParse(app?.schema);
  const fields = schema.success ? schema.data.fields : [];
  return {
    formVersionId: recipient.formVersionId,
    takingApplications: recipient.takingApplications,
    certifications: fields
      .filter((f) => f.knownIntent !== undefined && certifiesApplication(f.knownIntent))
      .map((f) => [f.label, f.description ?? ''].filter((s) => s !== '').join('\n')),
  };
}
