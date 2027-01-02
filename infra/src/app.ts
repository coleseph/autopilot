import { gmailMayBeOffered } from './gmail-offer.js';
import { type App, Tags, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import {
  loadConfig,
  PROMOTION_ORDER,
  type EnvConfig,
  type EnvName,
  type Lookup,
} from './config.js';
import { applySuppressions } from './nag.js';
import { CiStack } from './stacks/ci-stack.js';
import { parseImageDigests } from './constructs/registry.js';
import { JobMailStack } from './stacks/job-mail-stack.js';
import { MailStack } from './stacks/mail-stack.js';
import { PlatformStack } from './stacks/platform-stack.js';
import { ServicesStack } from './stacks/services-stack.js';

export interface BuiltStacks {
  readonly platform: PlatformStack;
  readonly ci: CiStack;
  /** Built only when the images, the domain and the certificates are all given (T-702 3b). */
  readonly services: ServicesStack | undefined;
  /** Notification email (T-717 part 5); only when the environment names a sending domain. */
  readonly mail: MailStack | undefined;
  /** Employers' replies (T-1014); only when the environment names a job mail domain. */
  readonly jobMail: JobMailStack | undefined;
}

export interface BuiltApp {
  readonly app: App;
  readonly stacks: { readonly dev: BuiltStacks; readonly prod: BuiltStacks };
  /** Present only when `stagingAccount` is given. */
  readonly staging: BuiltStacks | undefined;
}

/**
 * Builds both environments. `lookup` reads CDK context, then the environment
 * (e.g. `devAccount` falls back to CDK_DEV_ACCOUNT).
 */
export function buildApp(
  app: App,
  lookup?: Lookup,
  gmailOffered: () => boolean = gmailMayBeOffered,
): BuiltApp {
  const read: Lookup =
    lookup ??
    ((key) => {
      const fromContext: unknown = app.node.tryGetContext(key);
      if (typeof fromContext === 'string') return fromContext;
      const envKey = `CDK_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`;
      // A workflow passes every environment's variable, set or not: an empty one means "not configured".
      const fromEnv = process.env[envKey];
      return fromEnv === '' ? undefined : fromEnv;
    });

  const rawImages = read('images');
  const images = rawImages === undefined ? undefined : parseImageDigests(rawImages);

  const build = (name: EnvName): BuiltStacks => {
    const config = loadConfig(name, read, gmailOffered);
    const env = { account: config.account, region: config.region };
    const next = neighbour(read, name, 1);
    const previous = neighbour(read, name, -1);
    const platform = new PlatformStack(app, `Autopilot-${name}-platform`, {
      env,
      config,
      images,
      promoteTo: next,
      description: `Autopilot ${name}: network, data, storage, compute, edge`,
      terminationProtection: name !== 'dev',
    });
    const ci = new CiStack(app, `Autopilot-${name}-ci`, {
      env,
      config,
      existingOidcProviderArn: read(`${name}OidcProviderArn`),
      promoteFrom: previous,
      description: `Autopilot ${name}: GitHub OIDC deploy role`,
      terminationProtection: true,
    });
    const mail = buildMail(app, config, platform);
    const jobMail = buildJobMail(app, config, platform);
    const { services: svc } = config;
    const ready =
      images !== undefined &&
      svc.domain !== undefined &&
      config.certificateArn !== undefined &&
      svc.adminCertificateArn !== undefined &&
      svc.workosClientId !== undefined &&
      svc.workosStaffOrgId !== undefined &&
      svc.staffEmailDomain !== undefined;
    const services = ready
      ? new ServicesStack(app, `Autopilot-${name}-services`, {
          env,
          config,
          platform,
          images,
          ...(mail === undefined ? {} : { mail }),
          ...(jobMail === undefined ? {} : { jobMail }),
          description: `Autopilot ${name}: api, web, workers, admin and the ClamAV scanner`,
        })
      : undefined;
    for (const stack of [platform, ci, services, mail, jobMail].filter((s) => s !== undefined)) {
      Tags.of(stack).add('app', 'autopilot');
      Tags.of(stack).add('env', name);
      applySuppressions(stack, name, previous?.account);
    }
    return { platform, ci, services, mail, jobMail };
  };

  assertDistinctAccounts(read);
  // Staging exists only once its account is given: a synth without it (tests, a fresh clone) is unchanged.
  const stacks = { dev: build('dev'), prod: build('prod') };
  const staging = read('stagingAccount') === undefined ? undefined : build('staging');
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
  return { app, stacks, staging };
}

/** Notification email, where the environment names a domain for it. */
function buildMail(app: App, config: EnvConfig, platform: PlatformStack): MailStack | undefined {
  if (config.mailDomain === undefined) return undefined;
  const { name } = config;
  return new MailStack(app, `Autopilot-${name}-mail`, {
    env: { account: config.account, region: config.region },
    config,
    alarmTopic: platform.alarmTopic,
    secretsKey: platform.keys.secrets,
    trailLogGroup: platform.trailLogGroup,
    description: `Autopilot ${name}: notification email (SES, bounce events, VAPID)`,
    terminationProtection: name !== 'dev',
  });
}

/** Employers' replies (T-1014), where the environment names a domain for them. */
function buildJobMail(
  app: App,
  config: EnvConfig,
  platform: PlatformStack,
): JobMailStack | undefined {
  if (config.jobMailDomain === undefined) return undefined;
  const { name } = config;
  return new JobMailStack(app, `Autopilot-${name}-job-mail`, {
    env: { account: config.account, region: config.region },
    config,
    platform,
    description: `Autopilot ${name}: receiving employers' replies (SES, gate, store)`,
    terminationProtection: name !== 'dev',
  });
}

/** The next (+1) or previous (-1) environment in the promotion order, if its account is configured. */
function neighbour(
  read: Lookup,
  name: EnvName,
  step: 1 | -1,
): { env: EnvName; account: string } | undefined {
  const env = PROMOTION_ORDER[PROMOTION_ORDER.indexOf(name) + step];
  const account = env === undefined ? undefined : read(`${env}Account`);
  return env === undefined || account === undefined || account === ''
    ? undefined
    : { env, account };
}

/**
 * The registries' repository policies and the deploy roles are named per environment, not per account,
 * so a shared account would let one environment's deploy role touch another's images and data. Fail
 * synth if two environments are given the same account (watchdog on #343).
 */
export function assertDistinctAccounts(read: Lookup): void {
  const seen = new Map<string, EnvName>();
  for (const name of PROMOTION_ORDER) {
    const account = read(`${name}Account`);
    if (account === undefined || account === '') continue;
    const other = seen.get(account);
    if (other !== undefined)
      throw new Error(
        `${other} and ${name} are configured with the same AWS account: each environment needs its own`,
      );
    seen.set(account, name);
  }
  // An environment without an account is env-agnostic and deploys wherever the caller's credentials
  // point, so once staging or prod has an account every environment must name its own (watchdog on #359).
  const configured = (name: EnvName): boolean => (read(`${name}Account`) ?? '') !== '';
  if (configured('staging') || configured('prod')) {
    const missing = PROMOTION_ORDER.filter((n) => n !== 'staging' && !configured(n));
    if (missing.length > 0)
      throw new Error(
        `${missing.join(', ')} must also have an account once staging or prod has one (CDK_<ENV>_ACCOUNT)`,
      );
  }
}
