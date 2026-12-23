import { filesComplete, filesCreateUpload, filesDownload, filesGet } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { defineRoute } from '../routing/defineRoute';
import type { Principal } from '../deps';

const uid = (p: Principal | null): string => p?.userId ?? '';

/** Ownership is the RLS-scoped lookup inside the service; the route never trusts a client-supplied owner. */
export function registerFileRoutes(app: FastifyInstance): void {
  const files = () => app.autopilot.files;
  defineRoute(app, filesCreateUpload, {
    handler: async (ctx) => {
      const r = await files().requestUpload(uid(ctx.principal), ctx.body);
      return {
        fileId: r.fileId,
        uploadUrl: r.upload.url,
        uploadHeaders: r.upload.headers,
        expiresInSeconds: r.expiresInSeconds,
      };
    },
  });
  defineRoute(app, filesComplete, {
    ownership: (tx, p, id) => app.autopilot.filesRepo.ownedInTx(tx, p.userId, id),
    handler: async (ctx) => ({
      fileId: ctx.params.id,
      status: await files().complete(uid(ctx.principal), ctx.params.id),
    }),
  });
  defineRoute(app, filesGet, {
    ownership: (tx, p, id) => app.autopilot.filesRepo.ownedInTx(tx, p.userId, id),
    handler: (ctx) => files().status(uid(ctx.principal), ctx.params.id),
  });
  defineRoute(app, filesDownload, {
    ownership: (tx, p, id) => app.autopilot.filesRepo.ownedInTx(tx, p.userId, id),
    handler: (ctx) => files().downloadUrl(uid(ctx.principal), ctx.params.id),
  });
}
