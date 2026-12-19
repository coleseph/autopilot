# T-203 resume extractor image (docs/design/T-203.md section 4.1). Built from the repo root by the
# deploy pipeline after `pnpm --filter @autopilot/workers exec tsx src/resume/sandbox/build-lambda.ts`,
# which writes the single-file bundle to apps/workers/dist/resume-extract/.
# Base image pinned by digest in CI (tools/ci/pins); the tag here is for readability.
FROM public.ecr.aws/lambda/nodejs:22-arm64
COPY apps/workers/dist/resume-extract/sandbox.mjs ${LAMBDA_TASK_ROOT}/index.mjs
# Read-only code, no write access needed: the handler never touches the filesystem.
CMD ["index.handler"]
