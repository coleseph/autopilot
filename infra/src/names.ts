/**
 * Resource names the deploy pipeline needs to know without reading stack outputs, so the GitHub
 * deploy role (ci-stack.ts, deployed before anything else) can be scoped to exactly these.
 */
export const clusterName = (env: string): string => `autopilot-${env}`;
export const migrateFamily = (env: string): string => `autopilot-${env}-migrate`;
export const migrateExecutionRoleName = (env: string): string => `autopilot-${env}-migrate-exec`;
export const migrateLogGroupName = (env: string): string => `/autopilot/${env}/migrate`;
export const platformStackName = (env: string): string => `Autopilot-${env}-platform`;
export const servicesStackName = (env: string): string => `Autopilot-${env}-services`;
/** SSM parameters the deploy writes (the last good digests); never holds a secret. */
export const deployParameterPrefix = (env: string): string => `/autopilot/${env}/deploy`;

/** Name of an environment's GitHub OIDC deploy role (also named in the previous registry's pull policy). */
export const deployRoleName = (env: string): string => `autopilot-${env}-github-deploy`;
/** T-936 D7: the phone app's private symbols (source maps, dSYMs, R8 mappings). Named so CI can grant it. */
export const mobileSymbolsBucketName = (env: string, account: string): string =>
  `autopilot-${env}-mobile-symbols-${account}`;
/** The phone release workflow's role (T-936 D7), separate from the deploy role. */
/**
 * The GitHub environment of the symbols upload job, one per AWS account, so a dev release cannot
 * write prod symbols. It holds no signing or store secrets (those stay in T-939's `mobile-release`).
 */
export const MOBILE_RELEASE_ENVIRONMENT = (env: string): string => `mobile-release-${env}`;
export const mobileSymbolsUploadRoleName = (env: string): string =>
  `autopilot-${env}-mobile-symbols`;
/** The only prefix the upload role may write under: `symbols/<buildId>/...`. */
export const MOBILE_SYMBOLS_PREFIX = 'symbols/';
