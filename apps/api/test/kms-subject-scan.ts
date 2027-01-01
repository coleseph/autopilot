/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-meaningless-void-operator, max-lines-per-function -- compiler-API walk: the checker types are looser than they look */
/**
 * Static census of every place that binds a user to a KMS encryption context (CO-19, TM-KEY-02).
 *
 * The TypeScript checker finds each call that reaches KMS: a direct KeyManagementService call, the
 * key-service entry points (UserKeyring, ImportKeyService, CredentialCipher), and any call that
 * returns a UserKey or StagingKey (the services take a `KeyProvider` interface, so the type of the
 * result, not the receiver, is what identifies them). For each site it works out where the user id
 * comes from, and for a parameter it follows every caller (language service references) until the
 * value is the authenticated principal. The test registers each site, so a new one fails the build.
 */
import path from 'node:path';
import ts from 'typescript';

export const ROOT = path.resolve(import.meta.dirname, '../../..');
const PROJECTS = [
  'apps/api',
  'apps/workers',
  'apps/admin',
  'packages/inbox',
  'packages/db',
  'packages/core',
] as const;

const ENTRY = new Set([
  'UserKeyring.get',
  'UserKeyring.provision',
  'UserKeyring.rewrap',
  'ImportKeyService.create',
  'ImportKeyService.open',
  'MailCopyWriter.create',
  'MailCopyReader.open',
  'CredentialCipher.encrypt',
  'CredentialCipher.decrypt',
  'KeyManagementService.encrypt',
  'KeyManagementService.decrypt',
  'KeyManagementService.generateDataKey',
]);

export type Origin =
  | { readonly kind: 'param'; readonly name: string; readonly fn: string; readonly index: number }
  | { readonly kind: 'prop'; readonly object: string; readonly objectType: string }
  | { readonly kind: 'ref'; readonly name: string }
  | { readonly kind: 'other'; readonly text: string };

export interface Site {
  /** `file::function chain::callee` (+ `#n` for a second call in the same function). */
  readonly key: string;
  readonly file: string;
  readonly line: number;
  readonly origin: Origin;
  /** Set for a param origin inside apps/api: what the callers pass. */
  readonly callers: readonly CallerArg[];
}

export interface CallerArg {
  readonly where: string;
  readonly arg: string;
}

const rel = (f: string): string => path.relative(ROOT, f);
const isTest = (r: string): boolean => /\.test\.ts$|__tests__|\/test\/|\/e2e\//.test(r);

function fnChain(n: ts.Node): string[] {
  const names: string[] = [];
  for (let f: ts.Node | undefined = n.parent; f; f = f.parent) {
    if ((ts.isFunctionDeclaration(f) || ts.isMethodDeclaration(f)) && f.name)
      names.push(f.name.getText());
    else if (ts.isPropertyAssignment(f) || ts.isVariableDeclaration(f))
      names.push(f.name.getText());
  }
  return names.reverse();
}

function enclosingFunction(n: ts.Node): ts.FunctionLikeDeclaration | undefined {
  for (let f: ts.Node | undefined = n.parent; f; f = f.parent)
    if (ts.isFunctionLike(f) && 'body' in f) return f;
  return undefined;
}

/** The expression that names the user in a KMS-reaching call. */
function subjectExpr(call: ts.CallExpression, key: string): ts.Expression | undefined {
  if (key.startsWith('KeyManagementService.')) {
    for (const a of call.arguments) {
      if (!ts.isObjectLiteralExpression(a)) continue;
      for (const p of a.properties) {
        if (ts.isPropertyAssignment(p) && p.name.getText() === 'user_id') return p.initializer;
        if (ts.isShorthandPropertyAssignment(p) && p.name.getText() === 'user_id') return p.name;
      }
    }
    return undefined;
  }
  const first = call.arguments[0];
  if (/\.(encrypt|decrypt)$/.test(key) && first !== undefined) {
    // `refreshTokenRef(userId, id)`: the user is the builder's first argument.
    if (ts.isCallExpression(first)) return first.arguments[0];
    return first;
  }
  return first;
}

function originOf(e: ts.Expression | undefined, key: string, checker: ts.TypeChecker): Origin {
  if (e === undefined) return { kind: 'other', text: '(no subject argument)' };
  void key;
  if (ts.isIdentifier(e)) {
    const decl = checker.getSymbolAtLocation(e)?.declarations?.[0];
    if (decl && ts.isParameter(decl)) {
      const fn = decl.parent;
      const index = fn.parameters.indexOf(decl);
      const fnName = ts.isFunctionLike(fn) ? fnLabel(fn) : '?';
      return { kind: 'param', name: e.text, fn: fnName, index };
    }
  }
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
    const t = checker.getTypeAtLocation(e.expression);
    return { kind: 'prop', object: e.getText(), objectType: checker.typeToString(t) };
  }
  return { kind: 'other', text: e.getText().replace(/\s+/g, ' ') };
}

function fnLabel(fn: ts.SignatureDeclaration): string {
  if ('name' in fn && fn.name) return fn.name.getText();
  const p = fn.parent;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.name.getText();
  return '(anonymous)';
}

function openProject(dir: string) {
  const cfgPath = path.join(ROOT, dir, 'tsconfig.json');
  const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, path.dirname(cfgPath));
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) => {
      const text = ts.sys.readFile(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => path.dirname(cfgPath),
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const ls = ts.createLanguageService(host);
  const program = ls.getProgram();
  if (program === undefined) throw new Error(`no program for ${dir}`);
  return { ls, program, checker: program.getTypeChecker() };
}

type Project = ReturnType<typeof openProject>;

function nodeAt(sf: ts.SourceFile, start: number, length: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (n.getStart(sf) === start && n.getWidth(sf) === length) {
      found = n;
      return;
    }
    if (n.pos <= start && n.end >= start + length) ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** What each non-test caller of the function passes at `index`, found through references. */
export function callerArgs(
  project: Project,
  fn: ts.SignatureDeclaration,
  index: number,
): CallerArg[] {
  const nameNode =
    'name' in fn && fn.name
      ? fn.name
      : ts.isVariableDeclaration(fn.parent) || ts.isPropertyAssignment(fn.parent)
        ? fn.parent.name
        : undefined;
  if (nameNode === undefined) return [{ where: '(anonymous)', arg: '(unnamed function)' }];
  const sf = nameNode.getSourceFile();
  const out: CallerArg[] = [];
  for (const group of project.ls.findReferences(sf.fileName, nameNode.getStart(sf)) ?? [])
    for (const ref of group.references) {
      const r = rel(ref.fileName);
      if (ref.isDefinition || isTest(r) || r.includes('node_modules')) continue;
      const rsf = project.program.getSourceFile(ref.fileName);
      const node = rsf && nodeAt(rsf, ref.textSpan.start, ref.textSpan.length);
      const call = node?.parent?.parent;
      const direct = node?.parent;
      const callExpr =
        call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(node.parent)
          ? call
          : direct && ts.isCallExpression(direct)
            ? direct
            : undefined;
      if (callExpr === undefined || rsf === undefined) continue; // a type or a pass-by-name reference
      const line = rsf.getLineAndCharacterOfPosition(callExpr.getStart(rsf)).line + 1;
      out.push({
        where: `${r}:${String(line)}`,
        arg: callExpr.arguments[index]?.getText(rsf).replace(/\s+/g, ' ') ?? '(missing)',
      });
    }
  return out;
}

export function scan(): { sites: Site[]; projects: Map<string, Project> } {
  const sites = new Map<string, Site>();
  const projects = new Map<string, Project>();
  for (const dir of PROJECTS) {
    if (!ts.sys.fileExists(path.join(ROOT, dir, 'tsconfig.json'))) continue;
    const project = openProject(dir);
    projects.set(dir, project);
    const { program, checker } = project;
    for (const sf of program.getSourceFiles()) {
      const r = rel(sf.fileName);
      if (
        r.includes('node_modules') ||
        !/^(apps|packages)\//.test(r) ||
        isTest(r) ||
        r.startsWith('packages/crypto/')
      )
        continue;
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
          const decl = checker.getSymbolAtLocation(n.expression.name)?.declarations?.[0];
          const owner = decl?.parent;
          const cls =
            owner && (ts.isClassDeclaration(owner) || ts.isInterfaceDeclaration(owner))
              ? owner.name?.text
              : undefined;
          let key = cls === undefined ? '' : `${cls}.${n.expression.name.text}`;
          if (!ENTRY.has(key) && /^(encrypt|decrypt)$/.test(n.expression.name.text)) {
            // Credential seal and open ports (the Gmail refresh token): their first argument is a
            // FieldRef naming the user, whatever the interface is called.
            const first = checker.getResolvedSignature(n)?.getParameters()[0];
            const t = first && checker.getTypeOfSymbol(first);
            if (
              t?.getSymbol()?.getName() === 'FieldRef' ||
              t?.aliasSymbol?.getName() === 'FieldRef'
            )
              key = `${cls ?? '?'}.${n.expression.name.text}`;
          }
          if (!ENTRY.has(key) && !/\.(encrypt|decrypt)$/.test(key)) {
            const sig = checker.getResolvedSignature(n);
            const ret = sig ? checker.getReturnTypeOfSignature(sig) : undefined;
            const awaited = ret && checker.getAwaitedType(ret);
            const sym = awaited?.getSymbol()?.getName();
            key =
              sym === 'UserKey' || sym === 'StagingKey'
                ? `${cls ?? '?'}.${n.expression.name.text}`
                : '';
          }
          if (key !== '') {
            const chain = fnChain(n).join('>');
            const base = `${r}::${chain}::${key}`;
            let k = base;
            for (let i = 2; sites.has(k); i += 1) k = `${base}#${String(i)}`;
            const origin = originOf(subjectExpr(n, key), key, checker);
            const fnNode = enclosingFunction(n);
            void fnNode;
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
            const callers: CallerArg[] = [];
            if (origin.kind === 'param' && r.startsWith('apps/api/')) {
              const target = findParamOwner(n, origin.name);
              if (target) callers.push(...callerArgs(project, target, origin.index));
            }
            sites.set(k, { key: k, file: r, line, origin, callers });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  }
  return { sites: [...sites.values()], projects };
}

function findParamOwner(n: ts.Node, name: string): ts.SignatureDeclaration | undefined {
  for (let f: ts.Node | undefined = n.parent; f; f = f.parent)
    if (ts.isFunctionLike(f) && f.parameters.some((p) => p.name.getText() === name)) return f;
  return undefined;
}
