/** T-890: only the API task role may sign device tokens, in every environment and every step of a rotation. */
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { Keys, TOKEN_SIGNING, type TokenSigningGenerations } from '../src/constructs/keys.js';
import { GMAIL_CONTEXT, TEST_CONTEXT, allStacks, asArray, build, resources } from './helpers.js';

interface Statement {
  Sid?: string;
  Effect: string;
  Action?: string | string[];
  NotAction?: unknown;
  Resource?: unknown;
  Condition?: unknown;
}

const stacks = allStacks(build({ ...TEST_CONTEXT, ...GMAIL_CONTEXT }));
const signs = (a: string): boolean =>
  new RegExp(`^${a.replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test('kms:Sign');

/** Every identity policy statement of a stack, with the resource that carries it. */
function identityStatements(stack: Stack): [string, Statement][] {
  return resources(stack).flatMap(([id, r]) => {
    const p = r.Properties ?? {};
    const docs = [
      ...(/^AWS::IAM::(Managed)?Policy$/.test(r.Type) ? [p.PolicyDocument] : []),
      ...asArray(p.Policies as { PolicyDocument: unknown }[] | undefined).map(
        (x) => x.PolicyDocument,
      ),
    ];
    return docs.flatMap((d) =>
      asArray((d as { Statement: Statement | Statement[] }).Statement).map(
        (s): [string, Statement] => [id, s],
      ),
    );
  });
}

describe('device token signing keys', () => {
  const platforms = stacks.filter((s) =>
    resources(s).some(([, r]) => r.Properties?.KeyUsage === 'SIGN_VERIFY'),
  );

  it('gives every environment its own ES256 key', () => {
    expect(platforms.length).toBeGreaterThanOrEqual(2);
    for (const s of platforms) {
      const keys = resources(s).filter(([, r]) => r.Properties?.KeyUsage === 'SIGN_VERIFY');
      expect(keys).toHaveLength(TOKEN_SIGNING.published.length);
      for (const [, k] of keys) expect(k.Properties?.KeySpec).toBe('ECC_NIST_P256');
    }
  });

  it('only the API task role is allowed to sign, on the signing keys and for ES256 digests only (T-890 AC 3)', () => {
    const allowed = stacks.flatMap((s) =>
      identityStatements(s)
        .filter(([, st]) => st.Effect === 'Allow' && asArray(st.Action).some(signs))
        // A key administration wildcard would sign too, so `kms:*` counts as signing here.
        .map(([id, st]) => ({ stack: s.stackName, id, st })),
    );
    expect(allowed).toHaveLength(platforms.length);
    for (const { id, st } of allowed) {
      expect(id).toMatch(/^ComputeApiTaskRoleDefaultPolicy/);
      expect(st.Action).toBe('kms:Sign');
      // Exactly the published generations, so this holds at every step of a rotation.
      const named = asArray(st.Resource).map(
        (r) =>
          /^\{"Fn::GetAtt":\["KeysTokenSigning(\d)\w{8}","Arn"\]\}$/.exec(JSON.stringify(r))?.[1],
      );
      expect(named).toEqual(TOKEN_SIGNING.published.map(String));
      expect(st.Condition).toEqual({
        StringEquals: { 'kms:SigningAlgorithm': 'ECDSA_SHA_256', 'kms:MessageType': 'DIGEST' },
      });
    }
  });

  it('the key itself refuses to sign for every other principal, whatever IAM or a grant says (T-890 AC 3)', () => {
    for (const s of platforms) {
      const role = Object.values(resources(s)).find(([id]) => id.startsWith('ComputeApiTaskRole'));
      const roleName = role?.[1].Properties?.RoleName as string;
      expect(roleName).toMatch(/^autopilot-[a-z]+-api-task$/);
      for (const [, k] of resources(s).filter(
        ([, r]) => r.Properties?.KeyUsage === 'SIGN_VERIFY',
      )) {
        const policy = k.Properties?.KeyPolicy as {
          Statement: (Statement & { Principal: unknown })[];
        };
        const deny = policy.Statement.find((st) => st.Sid === 'DenySignExceptApi');
        expect(deny).toMatchObject({
          Effect: 'Deny',
          Principal: { AWS: '*' },
          Action: 'kms:Sign',
          Resource: '*',
          Condition: {
            ArnNotEquals: { 'aws:PrincipalArn': `arn:aws:iam::${s.account}:role/${roleName}` },
          },
        });
        expect(Object.keys(deny?.Condition as object)).toEqual(['ArnNotEquals']);
      }
    }
  });

  it('a rotation keeps the old key published, in three steps', () => {
    const keysOf = (tokenSigning: TokenSigningGenerations) => {
      const stack = new Stack(new App(), 'T', { env: { account: '1'.repeat(12), region: 'r' } });
      const keys = new Keys(stack, 'Keys', { envName: 'dev', retainData: true, tokenSigning });
      const ids = Object.entries(Template.fromStack(stack).findResources('AWS::KMS::Key'))
        .filter(([id]) => id.includes('TokenSigning'))
        .map(([id]) => id);
      const { signingAlias, otherPublishedAliases } = keys.tokenSigning;
      return { ids, signingAlias, otherPublishedAliases };
    };
    const alias = (n: number) => `alias/autopilot/dev/token-signing-${String(n)}`;
    const now = keysOf({ signing: 1, published: [1] });
    const publish = keysOf({ signing: 1, published: [1, 2] });
    const switched = keysOf({ signing: 2, published: [1, 2] });
    const drop = keysOf({ signing: 2, published: [2] });
    expect(publish).toMatchObject({ signingAlias: alias(1), otherPublishedAliases: [alias(2)] });
    expect(switched).toMatchObject({ signingAlias: alias(2), otherPublishedAliases: [alias(1)] });
    expect(drop).toMatchObject({ signingAlias: alias(2), otherPublishedAliases: [] });
    // The same generation is the same key in every step, never replaced.
    expect(publish.ids).toEqual(expect.arrayContaining(now.ids));
    expect(switched.ids.sort()).toEqual(publish.ids.sort());
    expect(publish.ids).toEqual(expect.arrayContaining(drop.ids));
    expect(() => keysOf({ signing: 2, published: [1] })).toThrow(/must be published/);
  });
});
