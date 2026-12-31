/**
 * The immutable record of what was sent (T-411), taken in the transaction that marks the
 * application submitted. Shared by the extension's observed submit (T-408), the Auto runner's
 * result (T-409) and the in-app send (T-969). The caller gets the user's data key before opening the transaction.
 */
import type { UserKey } from '@autopilot/crypto';
import { createSnapshot, listArtifacts, loadReadyAnswers, type Tx } from '@autopilot/db';

export async function snapshotSubmittedApplication(
  tx: Tx,
  userId: string,
  applicationId: string,
  formSchemaId: string | null,
  key: UserKey,
  /** The fields that went out, when some answers did not (T-969: the self-ID ones); absent means all. */
  sent?: ReadonlySet<string>,
): Promise<void> {
  const answers = (await loadReadyAnswers(tx, applicationId)).filter(
    (a) => sent === undefined || sent.has(a.fieldSignature),
  );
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
