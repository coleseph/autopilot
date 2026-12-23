import { type App, Tags, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { loadConfig, type EnvName, type Lookup } from './config.js';
import { applySuppressions } from './nag.js';
import { CiStack } from './stacks/ci-stack.js';
import { parseImageDigests } from './constructs/registry.js';
import { PlatformStack } from './stacks/platform-stack.js';
import { ServicesStack } from './stacks/services-stack.js';

export interface BuiltApp {
  readonly app: App;
  readonly stacks: Record<
    EnvName,
    {
      readonly platform: PlatformStack;
      readonly ci: CiStack;
      /** Built only when the images, the domain and the certificates are all given (3b). */
      readonly services: ServicesStack | undefined;
    }
  >;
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

  const build = (name: EnvName): BuiltApp['stacks'][EnvName] => {
    const config = loadConfig(name, read);
    const env = { account: config.account, region: config.region };
    const platform = new PlatformStack(app, `Autopilot-${name}-platform`, {
      env,
      config,
      images,
      description: `Autopilot ${name}: network, data, storage, compute, edge`,
      terminationProtection: name === 'prod',
    });
    const ci = new CiStack(app, `Autopilot-${name}-ci`, {
      env,
      config,
      existingOidcProviderArn: read(`${name}OidcProviderArn`),
      description: `Autopilot ${name}: GitHub OIDC deploy role`,
      terminationProtection: true,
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
          description: `Autopilot ${name}: api, web, workers, admin and the ClamAV scanner`,
        })
      : undefined;
    for (const stack of services === undefined ? [platform, ci] : [platform, ci, services]) {
      Tags.of(stack).add('app', 'autopilot');
      Tags.of(stack).add('env', name);
      applySuppressions(stack, name);
    }
    return { platform, ci, services };
  };

  const stacks = { dev: build('dev'), prod: build('prod') };
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
  return { app, stacks };
}
