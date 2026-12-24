# syntax=docker/dockerfile:1.12
# CO-17 (TM-RUN-02): image for apps/runner, the Auto lane's one-attempt browser task (T-409 section 5).
# Build from the repo root:
#   docker buildx build --platform linux/arm64 -f deploy/images/runner.Dockerfile .
#
# Chromium is the build Playwright pins (playwright-core browsers.json), headless shell only, so a
# Chromium security fix ships by bumping Playwright; `autopilot.chromium.revision` below must equal
# that revision (tools/build/dockerfiles.test.ts). Chromium needs glibc, NSS, fonts and friends, so
# the runtime is Ubuntu 24.04 (a Playwright-supported OS) with only Playwright's own dependency list,
# then flattened onto scratch with every shell, awk, apt, dpkg and perl binary and every setuid bit gone.
# Fargate gives no unprivileged user namespaces, so Chromium's own sandbox cannot start: the runner
# launches with chromiumSandbox false and the container is the boundary (read-only root, all
# capabilities dropped, uid 65532, /tmp the only writable path, no AWS credentials, own VPC).
# Base images are pinned by digest (multi-arch index); bump them on purpose.
# node:22-bookworm-slim, checked 2026-12-20
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /src
RUN corepack enable
COPY . .
# Scripts are off: nothing the build needs runs a postinstall.
RUN pnpm install --frozen-lockfile --ignore-scripts
# BUILD_TARGET is one of the three submit-guard signals (T-008); every image that leaves CI is prod.
ARG BUILD_TARGET=prod
RUN pnpm exec tsx tools/build/bundle-app.ts runner --target ${BUILD_TARGET} \
 && rm -f apps/runner/dist/meta.json \
 && mkdir -p /out/app/node_modules \
 && cp -r apps/runner/dist/. /out/app/ \
 && cp -rL apps/runner/node_modules/playwright /out/app/node_modules/playwright \
 && cp -rL "$(node -p "require('node:path').dirname(require.resolve('playwright-core/package.json', { paths: [require.resolve('playwright', { paths: ['apps/runner'] })] }))")" /out/app/node_modules/playwright-core

# ubuntu:24.04, checked 2026-12-24
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS runtime
COPY --from=build --chown=0:0 /usr/local/bin/node /usr/local/bin/node
COPY --from=build --chown=0:0 /out/app/ /app/
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Security updates for the pinned base first (the Trivy gate fails on a fixed HIGH or CRITICAL),
# then Playwright's dependency list for this OS (no recommends), then the pinned headless shell.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
 && node /app/node_modules/playwright-core/cli.js install-deps chromium-headless-shell \
 && node /app/node_modules/playwright-core/cli.js install chromium-headless-shell \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt /var/log/* /root/.cache /tmp/* \
 && find / -xdev -type f -perm /6000 -exec chmod a-s {} + \
 && chmod -R a+rX,go-w /ms-playwright /app \
 && rm -f /usr/bin/sh /usr/bin/dash /usr/bin/bash /usr/bin/rbash /usr/bin/perl /usr/bin/perl5* \
          /usr/bin/apt /usr/bin/apt-get /usr/bin/apt-cache /usr/bin/apt-config /usr/bin/apt-key \
          /usr/bin/apt-mark /usr/bin/dpkg /usr/bin/dpkg-* /usr/bin/su /usr/bin/passwd \
          /usr/bin/awk /usr/bin/mawk

# One flat layer: nothing removed above survives in a lower layer.
FROM scratch
ARG GIT_SHA=unknown
COPY --from=runtime --chown=0:0 / /
LABEL org.opencontainers.image.source="https://github.com/coleseph/autopilot" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.title="autopilot-runner" \
      autopilot.chromium.revision="1243"
WORKDIR /app
# No --disallow-code-generation-from-strings here, unlike the services: Playwright's client builds
# functions from strings to serialize page.evaluate calls and refuses every call without it.
ENV NODE_ENV=production \
    NODE_OPTIONS="--enable-source-maps" \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HOME=/tmp \
    PATH=/usr/local/bin:/usr/bin
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/node", "/app/main.js"]
