# T-203 resume extractor image (docs/design/T-203.md section 4.1). Built from the repo root by the
# deploy pipeline after `pnpm --filter @autopilot/workers exec tsx src/resume/sandbox/build-lambda.ts`,
# which writes the single-file bundle to apps/workers/dist/resume-extract/.
# Base image pinned by digest (public.ecr.aws/lambda/nodejs:22-arm64 as of 2026-12-19); bump it on
# purpose when the base image ships a security fix (docs/runbooks/infra.md step 5).
FROM public.ecr.aws/lambda/nodejs:22-arm64@sha256:5fcf63a5195091d4063cc29705432d803e6674484c802407072a4aab2fb8f955
COPY apps/workers/dist/resume-extract/sandbox.mjs ${LAMBDA_TASK_ROOT}/index.mjs
# Read-only code, no write access needed: the handler never touches the filesystem.
CMD ["index.handler"]
