# syntax=docker/dockerfile:1.12
# T-965 part 5 image for apps/employer, built like web.Dockerfile (T-702 section 3.2). Build from the
# repo root: docker buildx build --platform linux/arm64 -f deploy/images/employer.Dockerfile .
# node:22-bookworm-slim, checked 2026-12-20
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts
# The employer app has no e2e build or fixture sources.
ENV NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @autopilot/employer exec next build --webpack

# distroless nodejs22 nonroot (Debian 13), checked 2026-12-30: no shell, no package manager, uid 65532.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.source="https://github.com/coleseph/autopilot" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.title="autopilot-employer"
WORKDIR /app
COPY --from=build --chown=0:0 /src/apps/employer/.next/standalone/ /app/
COPY --from=build --chown=0:0 /src/apps/employer/.next/static /app/apps/employer/.next/static
# The healthcheck script the ECS container health check runs (the image has no shell or HTTP client tools).
COPY --chown=0:0 tools/build/healthcheck.mjs /app/healthcheck.mjs
# No --disallow-code-generation-from-strings here, unlike the other images: Next's compiled `depd`
# (inside `send`) calls `new Function` while its server boots, so the flag stops it at start-up
# (EvalError, checked 2026-12-20, T-702 section 3.1). Revisit when Next drops that code.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3100 NEXT_TELEMETRY_DISABLED=1
USER 65532:65532
EXPOSE 3100
CMD ["apps/employer/server.js"]
