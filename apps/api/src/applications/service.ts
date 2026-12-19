import type { ApplicationSnapshotView } from '@autopilot/contracts';
import { applications, listArtifacts, readSnapshotMeta, type Tx } from '@autopilot/db';
import { and, eq } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { ApplicationsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Applications read side (T-411). Reads only: snapshots are written by the submit step. */
export function createApplicationsService(): ApplicationsService {
  const owns = async (tx: UserTx, userId: string, applicationId: string): Promise<boolean> => {
    const [row] = await db(tx)
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
      .limit(1);
    return row !== undefined;
  };
  return {
    ownsApplication: owns,
    async snapshot(tx, _userId, applicationId): Promise<ApplicationSnapshotView> {
      const meta = await readSnapshotMeta(db(tx), applicationId);
      const list = await listArtifacts(db(tx), applicationId);
      return {
        applicationId,
        snapshot:
          meta === null
            ? null
            : {
                id: meta.id,
                submittedAt: meta.submittedAt?.toISOString() ?? null,
                resumeArtifactId: meta.resumeArtifactId,
                coverArtifactId: meta.coverArtifactId,
                formSchemaId: meta.formSchemaId,
                answersDigest: meta.answersDigest,
              },
        artifacts: list.map((a) => ({
          id: a.id,
          kind: a.kind,
          contentSha256: a.contentSha256,
          factIds: [...a.factIds],
          promptVersion: a.promptVersion,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    },
  };
}
