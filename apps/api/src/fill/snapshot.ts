/**
 * The immutable record of what was sent (T-411), taken in the transaction that marks the
 * application submitted. Shared by the extension's observed submit (T-408) and the Auto runner's
 * result (T-409). The caller gets the user's data key before opening the transaction.
 */
import type { UserKey } from '@autopilot/crypto';
import { createSnapshot, listArtifacts, loadReadyAnswers, type Tx } from '@autopilot/db';

export async function snapshotSubmittedApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchemaId: string | null,
  key: UserKey,
): Promise<void> {
  const answers = await loadReadyAnswers(tx, applicationId);
  const arts = await listArtifacts(tx, applicationId);
  const latest = (kind: 'resume' | 'cover_letter') =>
    arts.filter((a) => a.kind === kind).at(-1)?.id ?? null;
  await createSnapshot(tx, {
    userId,
    applicationId,
    resumeArtifactId: latest('resume'),
    coverArtifactId: latest('cover_letter'),
    formSchemaId,
    answers: answers.map((a) => ({
      fieldSignature: a.fieldSignature,
      intentKey: a.intentKey,
      value: a.value,
      answerRef: a.answerRef,
      factIds: a.factIds,
      sensitive: false,
    })),
    submittedAt: new Date(),
    key,
  });
}
