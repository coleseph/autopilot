/**
 * A stack and its nested stacks as one flat graph, keyed by construct path, with every logical id
 * replaced by the path of what it points at. Two builds that differ only in where a resource lives
 * (the platform stack or a nested stack) flatten to the same map, so a test can prove that moving a
 * construct into a nested stack changed no IAM policy, firewall rule or security group rule by
 * content, not by logical id (T-809 follow-up: the Auto lane split).
 */
import { CfnResource, NestedStack, type Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { createHash } from 'node:crypto';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Res = { Type: string; Properties?: Json; DependsOn?: string | string[]; Condition?: string };
type Tpl = {
  Resources?: Record<string, Res>;
  Parameters?: Record<string, unknown>;
  Outputs?: Record<string, { Value: Json }>;
};

export interface FlatResource {
  type: string;
  properties: Json;
}

interface Ctx {
  stack: Stack;
  tpl: Tpl;
  /** logical id -> construct path (without the nested stack segment) */
  paths: Map<string, string>;
  /** the AWS::CloudFormation::Stack resource of this stack in its parent, if nested */
  nestedParams?: Record<string, Json>;
}

/** Drops the id of every nested stack between the root stack and the resource. */
function cleanPath(root: Stack, cfn: CfnResource, nestedIds: Set<string>): string {
  const rel = cfn.node.path.slice(root.node.path.length + 1).split('/');
  return rel.filter((seg) => !nestedIds.has(seg)).join('/');
}

function must<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`missing ${what}`);
  return v;
}

export function nestedOf(stack: Stack): NestedStack[] {
  return stack.node.findAll().filter((n): n is NestedStack => n instanceof NestedStack);
}

/** The resources of the root stack and its nested stacks, normalised. `skipNested` names nested stacks whose own path segment is dropped. */
export function flatten(root: Stack, dropSegments: string[] = []): Map<string, FlatResource> {
  const nested = nestedOf(root);
  const nestedIds = new Set(dropSegments);
  const stacks: Stack[] = [root, ...nested];
  const ctxOf = new Map<Stack, Ctx>();
  for (const s of stacks) {
    const tpl = Template.fromStack(s).toJSON() as Tpl;
    const paths = new Map<string, string>();
    for (const c of s.node.findAll()) {
      if (c instanceof CfnResource && c.stack === s) {
        paths.set(s.resolve(c.logicalId) as string, cleanPath(root, c, nestedIds));
      }
    }
    ctxOf.set(s, { stack: s, tpl, paths });
  }
  // The nested stack resource (in its parent) knows the parameter values and the output names.
  const nestedResOf = new Map<Stack, { parent: Ctx; logicalId: string }>();
  for (const n of nested) {
    const parent = must(ctxOf.get(n.nestedStackParent as Stack), 'parent stack');
    const logicalId = parent.stack.resolve(
      (n.nestedStackResource as CfnResource).logicalId,
    ) as string;
    const res = parent.tpl.Resources?.[logicalId];
    const props = res?.Properties as { Parameters?: Record<string, Json> } | undefined;
    must(ctxOf.get(n), 'nested stack').nestedParams = props?.Parameters ?? {};
    nestedResOf.set(n, { parent, logicalId });
  }
  const nestedByLogicalId = (parent: Ctx, id: string): NestedStack | undefined =>
    nested.find(
      (n) => nestedResOf.get(n)?.parent === parent && nestedResOf.get(n)?.logicalId === id,
    );

  const norm = (v: Json, ctx: Ctx): Json => {
    if (Array.isArray(v)) return v.map((x) => norm(x, ctx));
    // Name tags carry the construct path, which gains the nested stack's id.
    if (typeof v === 'string')
      return dropSegments.reduce((t, seg) => t.replaceAll(`/${seg}/`, '/'), v);
    if (v === null || typeof v !== 'object') return v;
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === 'Ref') {
      const id = v.Ref as string;
      if (ctx.nestedParams !== undefined && ctx.tpl.Parameters?.[id] !== undefined) {
        const parent = must(nestedResOf.get(ctx.stack), 'nested stack resource').parent;
        return norm(ctx.nestedParams[id] as Json, parent);
      }
      const p = ctx.paths.get(id);
      return p === undefined ? v : { ref: p };
    }
    if (keys.length === 1 && keys[0] === 'Fn::GetAtt') {
      const [id, attr] = v['Fn::GetAtt'] as [string, string];
      const n = nestedByLogicalId(ctx, id);
      if (n !== undefined && attr.startsWith('Outputs.')) {
        const child = must(ctxOf.get(n), 'nested stack');
        const out = Object.entries(child.tpl.Outputs ?? {}).find(
          ([name]) => `Outputs.${name}` === attr,
        );
        return out === undefined ? v : norm(out[1].Value, child);
      }
      const p = ctx.paths.get(id);
      return p === undefined ? v : { getAtt: [p, attr] };
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x, ctx)]));
  };

  const out = new Map<string, FlatResource>();
  for (const s of stacks) {
    const ctx = must(ctxOf.get(s), 'stack');
    for (const [id, r] of Object.entries(ctx.tpl.Resources ?? {})) {
      if (r.Type === 'AWS::CloudFormation::Stack') continue;
      let key = ctx.paths.get(id) ?? id;
      // CDK gives each stack its own copy of a singleton (custom resource providers): keep both.
      if (out.has(key)) key = `${ctx.stack.node.path}:${key}`;
      if (out.has(key)) throw new Error(`duplicate path ${key}`);
      out.set(key, { type: r.Type, properties: norm(r.Properties ?? {}, ctx) });
    }
  }
  return out;
}

export const digest = (v: unknown): string =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

/**
 * CloudFormation's own ordering view of a stack with nested stacks: a cycle here is a deploy-time
 * "circular dependency" that synth does not report. Nested stack resources are nodes of the parent;
 * they depend on whatever their parameters point at, and anything that reads one of their outputs
 * depends on them.
 */
export function dependencyCycle(stack: Stack): string[] | undefined {
  const tpl = Template.fromStack(stack).toJSON() as Tpl;
  const edges = new Map<string, Set<string>>();
  const refsIn = (v: unknown, acc: Set<string>): void => {
    if (Array.isArray(v)) {
      for (const x of v) refsIn(x, acc);
    } else if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.Ref === 'string') acc.add(o.Ref);
      if (Array.isArray(o['Fn::GetAtt'])) acc.add(o['Fn::GetAtt'][0] as string);
      for (const x of Object.values(o)) refsIn(x, acc);
    }
  };
  for (const [id, r] of Object.entries(tpl.Resources ?? {})) {
    const acc = new Set<string>();
    refsIn(r.Properties, acc);
    const d = r.DependsOn;
    for (const x of d === undefined ? [] : Array.isArray(d) ? d : [d]) acc.add(x);
    acc.delete(id);
    edges.set(id, new Set([...acc].filter((x) => tpl.Resources?.[x] !== undefined)));
  }
  const state = new Map<string, 1 | 2>();
  const trail: string[] = [];
  const visit = (id: string): string[] | undefined => {
    if (state.get(id) === 2) return undefined;
    if (state.get(id) === 1) return [...trail.slice(trail.indexOf(id)), id];
    state.set(id, 1);
    trail.push(id);
    for (const t of edges.get(id) ?? []) {
      const c = visit(t);
      if (c !== undefined) return c;
    }
    trail.pop();
    state.set(id, 2);
    return undefined;
  };
  for (const id of edges.keys()) {
    const c = visit(id);
    if (c !== undefined) return c;
  }
  return undefined;
}
