# syntax=docker/dockerfile:1.12
# T-702 image for apps/admin (docs/design/T-702.md section 3). Build from the repo root:
#   docker buildx build --platform linux/arm64 -f deploy/images/admin.Dockerfile .
# Both base images are pinned by digest (multi-arch index); bump them on purpose when a base ships a
# security fix, and let the deploy pipeline's Trivy scan decide whether it must happen sooner.
# node:22-bookworm-slim, checked 2026-12-20
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /src
RUN corepack enable
COPY . .
# Scripts are off: nothing the build needs runs a postinstall.
RUN pnpm install --frozen-lockfile --ignore-scripts
# BUILD_TARGET is one of the three submit-guard signals (T-008); every image that leaves CI is prod.
ARG BUILD_TARGET=prod
RUN pnpm exec tsx tools/build/bundle-app.ts admin --target ${BUILD_TARGET} \
 && rm -f apps/admin/dist/meta.json

# distroless nodejs22 nonroot (Debian 13), checked 2026-12-30: no shell, no package manager, uid 65532.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/coleseph/autopilot" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.title="autopilot-admin"
WORKDIR /app
# Owned by root and read-only to the runtime user: the process cannot rewrite its own code.
# The console reads its CSS and JS from ../public next to dist (apps/admin/src/app.ts), so the app
# keeps its repo layout under /app.
COPY --from=build --chown=0:0 /src/apps/admin/dist/ /app/apps/admin/dist/
COPY --from=build --chown=0:0 /src/apps/admin/public/ /app/apps/admin/public/
# RDS CA bundle for TLS verify-full with IAM database auth (T-702 section 6); sha256 in docs/runbooks/deploy.md.
COPY --chown=0:0 deploy/certs/rds-global-bundle.pem /app/certs/rds-global-bundle.pem
ENV NODE_ENV=production \
    NODE_OPTIONS="--disallow-code-generation-from-strings --enable-source-maps"
USER 65532:65532
EXPOSE 8090
CMD ["/app/apps/admin/dist/main.js"]
