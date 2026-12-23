import { type App, Tags, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { loadConfig, PROMOTION_ORDER, type EnvName, type Lookup } from './config.js';
import { applySuppressions } from './nag.js';
import { CiStack } from './stacks/ci-stack.js';
import { parseImageDigests } from './constructs/registry.js';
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
export function buildApp(app: App, lookup?: Lookup): BuiltApp {
  const read: Lookup =
    lookup ??
    ((key) => {
      const fromContext: unknown = app.node.tryGetContext(key);
      if (typeof fromContext === 'string') return fromContext;
      const envKey = `CDK_${key.replace(/([A-Z])/g, '_$1').toUpperCase()}`;
      return process.env[envKey];
    });

  const rawImages = read('images');
  const images = rawImages === undefined ? undefined : parseImageDigests(rawImages);

  const build = (name: EnvName): BuiltStacks => {
    const config = loadConfig(name, read);
    const env = { account: config.account, region: config.region };
    const platform = new PlatformStack(app, `Autopilot-${name}-platform`, {
      env,
      config,
      images,
      description: `Autopilot ${name}: network, data, storage, compute, edge`,
      terminationProtection: name !== 'dev',
    });
    const ci = new CiStack(app, `Autopilot-${name}-ci`, {
      env,
      config,
      existingOidcProviderArn: read(`${name}OidcProviderArn`),
      description: `Autopilot ${name}: GitHub OIDC deploy role`,
      terminationProtection: true,
    });
    const mail =
      config.mailDomain === undefined
        ? undefined
        : new MailStack(app, `Autopilot-${name}-mail`, {
            env,
            config,
            alarmTopic: platform.alarmTopic,
            secretsKey: platform.keys.secrets,
            description: `Autopilot ${name}: notification email (SES, bounce events, VAPID)`,
            terminationProtection: name !== 'dev',
          });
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
          description: `Autopilot ${name}: api, web, workers, admin and the ClamAV scanner`,
        })
      : undefined;
    for (const stack of [platform, ci, ...(services ? [services] : []), ...(mail ? [mail] : [])]) {
      Tags.of(stack).add('app', 'autopilot');
      Tags.of(stack).add('env', name);
      applySuppressions(stack, name);
    }
    return { platform, ci, services, mail };
  };

  assertDistinctAccounts(read);
  // Staging exists only once its account is given: a synth without it (tests, a fresh clone) is unchanged.
  const stacks = { dev: build('dev'), prod: build('prod') };
  const staging = read('stagingAccount') === undefined ? undefined : build('staging');
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
  return { app, stacks, staging };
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
}
