import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as TypeScript from 'typescript';
import { loadTypeScript, type TypeScriptApi } from './load-typescript';
import { loadJayConfigForCredentials } from './load-validation-suppressions';
import { modifiedTimeOrUndefined, readDirEntries, readTextOrUndefined } from './safe-fs';

/**
 * Finds the pages that log members in or register them, by reading page TS (Design Log #74 →
 * Detection). Pure apart from reading files; memoized per project + file fingerprint so the page
 * and project validators of one `jay-stack validate` run share a single scan.
 */

export type AuthCall = 'login' | 'register';
type MemberCall = AuthCall | 'sendPasswordReset';

export interface AuthPage {
    /** Absolute path of the `page.jay-html` next to the page's TS. */
    pageJayHtml: string;
    calls: Set<AuthCall>;
}

export interface StorageWrite {
    /** Project-relative path. */
    file: string;
    key: string;
    line: number;
    /**
     * `password` when the value is provably the password argument of login()/register();
     * `flag` when it is a boolean or number literal, which cannot be a credential.
     */
    value: 'password' | 'flag' | 'unknown';
}

export interface CredentialScan {
    pages: AuthPage[];
    /** Project-relative page TS files that call `login(`, sorted. */
    loginCallers: string[];
    projectCallsReset: boolean;
    storageWrites: StorageWrite[];
}

const MEMBERS_MODULES = new Set([
    '@jay-framework/wix-members',
    '@jay-framework/wix-members/client',
]);
const CONTEXT_EXPORT = 'WIX_MEMBERS_CONTEXT';
const CONTEXT_TYPE_EXPORT = 'WixMembersContext';
const MEMBER_CALLS = new Set<MemberCall>(['login', 'register', 'sendPasswordReset']);
const STORAGE_RECEIVERS = new Set(
    ['localStorage', 'sessionStorage'].flatMap((name) => [
        name,
        `window.${name}`,
        `globalThis.${name}`,
    ]),
);
const PAGE_FILE = /^page\.tsx?$/;
const TS_FILE = /\.tsx?$/;

interface CachedScan {
    fingerprint: string;
    scan: CredentialScan;
    importedFiles: string[];
}

const cache = new Map<string, CachedScan>();

export async function findAuthPages(projectRoot: string): Promise<CredentialScan> {
    const { pagesDir } = loadJayConfigForCredentials(projectRoot);
    const pageFiles = listTsFiles(pagesDir).filter((file) => PAGE_FILE.test(path.basename(file)));
    const srcFiles = listTsFiles(path.join(projectRoot, 'src'));
    const cached = cache.get(projectRoot);
    const fingerprintOf = (extra: string[]) => fingerprint([...pageFiles, ...srcFiles, ...extra]);
    if (cached && cached.fingerprint === fingerprintOf(cached.importedFiles)) return cached.scan;

    const ts = await loadTypeScript();
    const scanner = new ProjectScanner(ts, projectRoot);
    const scan = scanner.scan(pageFiles, srcFiles);
    cache.set(projectRoot, {
        scan,
        importedFiles: scanner.importedFiles,
        fingerprint: fingerprintOf(scanner.importedFiles),
    });
    return scan;
}

class ProjectScanner {
    readonly importedFiles: string[] = [];

    constructor(
        private readonly ts: TypeScriptApi,
        private readonly projectRoot: string,
    ) {}

    scan(pageFiles: string[], srcFiles: string[]): CredentialScan {
        const pages: AuthPage[] = [];
        const loginCallers: string[] = [];
        let projectCallsReset = false;
        for (const pageFile of [...pageFiles].sort()) {
            const calls = this.memberCallsInPage(pageFile);
            if (calls.has('sendPasswordReset')) projectCallsReset = true;
            if (calls.has('login')) loginCallers.push(this.relative(pageFile));
            const authCalls = new Set([...calls].filter(isAuthCall));
            const pageJayHtml = path.join(path.dirname(pageFile), 'page.jay-html');
            if (authCalls.size && fs.existsSync(pageJayHtml)) {
                pages.push({ pageJayHtml: path.resolve(pageJayHtml), calls: authCalls });
            }
        }
        const storageWrites = srcFiles.flatMap((file) => this.storageWritesIn(file));
        return { pages, loginCallers, projectCallsReset, storageWrites };
    }

    private memberCallsInPage(pageFile: string): Set<MemberCall> {
        const sourceFile = this.parse(pageFile);
        const contextName = importedContextName(this.ts, sourceFile);
        const calls = new Set<MemberCall>();
        if (!contextName) return calls;
        this.visit(sourceFile, (node) => {
            const component = this.interactiveContextParameter(node, sourceFile, contextName);
            if (!component) return;
            const helpers = (name: string) =>
                this.resolveRelativeImport(sourceFile, pageFile, name);
            for (const call of this.callsThroughContext(
                component.body,
                component.parameter,
                helpers,
            )) {
                calls.add(call);
            }
        });
        return calls;
    }

    /** For a `.withInteractive(fn)` call, the body of `fn` and its WIX_MEMBERS_CONTEXT parameter. */
    private interactiveContextParameter(
        node: TypeScript.Node,
        sourceFile: TypeScript.SourceFile,
        contextName: string,
    ): { body: TypeScript.Node; parameter: TypeScript.BindingName } | undefined {
        const ts = this.ts;
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
        if (node.expression.name.text !== 'withInteractive') return;
        const chain = builderChain(ts, node.expression.expression);
        const contexts = chain.get('withContexts') ?? [];
        const contextIndex = contexts.findIndex(
            (arg) => ts.isIdentifier(arg) && arg.text === contextName,
        );
        if (contextIndex < 0) return;
        // Interactive params: (props, refs[, signals, carryForward], ...contexts) — the two extra
        // params exist only when the chain has .withFastRender (fullstack-component builder).
        const prefix = chain.has('withFastRender') ? 4 : 2;
        const fn = resolveFunction(ts, sourceFile, node.arguments[0]);
        const parameter = fn?.parameters[prefix + contextIndex];
        if (!fn?.body || !parameter) return;
        return { body: fn.body, parameter: parameter.name };
    }

    private callsThroughContext(
        body: TypeScript.Node,
        parameter: TypeScript.BindingName,
        resolveHelper?: (name: string) => HelperFunction | undefined,
    ): Set<MemberCall> {
        const ts = this.ts;
        const contextNames = new Set<string>();
        const methodAliases = new Map<string, string>();
        bindContextName(ts, parameter, contextNames, methodAliases);
        this.visit(body, (node) => {
            if (!ts.isVariableDeclaration(node) || !node.initializer) return;
            if (ts.isIdentifier(node.initializer) && contextNames.has(node.initializer.text)) {
                bindContextName(ts, node.name, contextNames, methodAliases);
            }
        });

        const calls = new Set<MemberCall>();
        const addIfMemberCall = (name: string) => {
            if (MEMBER_CALLS.has(name as MemberCall)) calls.add(name as MemberCall);
        };
        this.visit(body, (node) => {
            if (!ts.isCallExpression(node)) return;
            const callee = node.expression;
            if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
                if (contextNames.has(callee.expression.text)) addIfMemberCall(callee.name.text);
                return;
            }
            if (!ts.isIdentifier(callee)) return;
            const aliased = methodAliases.get(callee.text);
            if (aliased) return addIfMemberCall(aliased);
            const argIndex = node.arguments.findIndex(
                (arg) => ts.isIdentifier(arg) && contextNames.has(arg.text),
            );
            const helper = argIndex >= 0 ? resolveHelper?.(callee.text) : undefined;
            const helperParameter = helper?.fn.parameters[argIndex];
            if (!helper?.fn.body || !helperParameter) return;
            // One level only: helpers' own helpers are not followed (Design Log #74 → Detection).
            for (const call of this.callsThroughContext(helper.fn.body, helperParameter.name)) {
                calls.add(call);
            }
        });
        return calls;
    }

    private resolveRelativeImport(
        sourceFile: TypeScript.SourceFile,
        fromFile: string,
        localName: string,
    ): HelperFunction | undefined {
        const ts = this.ts;
        for (const statement of sourceFile.statements) {
            if (
                !ts.isImportDeclaration(statement) ||
                !ts.isStringLiteral(statement.moduleSpecifier)
            ) {
                continue;
            }
            const specifier = statement.moduleSpecifier.text;
            if (!specifier.startsWith('.')) continue;
            const named = statement.importClause?.namedBindings;
            if (!named || !ts.isNamedImports(named)) continue;
            const element = named.elements.find((e) => e.name.text === localName);
            if (!element) continue;
            const file = resolveModuleFile(path.resolve(path.dirname(fromFile), specifier));
            if (!file) return;
            this.importedFiles.push(file);
            const target = this.parse(file);
            const fn = findTopLevelFunction(
                ts,
                target,
                (element.propertyName ?? element.name).text,
            );
            return fn ? { fn } : undefined;
        }
    }

    private storageWritesIn(file: string): StorageWrite[] {
        const ts = this.ts;
        const sourceFile = this.parse(file);
        const writes: StorageWrite[] = [];
        this.visit(sourceFile, (node) => {
            if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression))
                return;
            if (node.expression.name.text !== 'setItem') return;
            if (!STORAGE_RECEIVERS.has(node.expression.expression.getText(sourceFile))) return;
            const key = node.arguments[0];
            if (!key || !(ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)))
                return;
            const line =
                sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
            const value = this.classifyStoredValue(node, node.arguments[1]);
            writes.push({ file: this.relative(file), key: key.text, line, value });
        });
        return writes;
    }

    private classifyStoredValue(
        setItemCall: TypeScript.CallExpression,
        value: TypeScript.Expression | undefined,
    ): StorageWrite['value'] {
        const ts = this.ts;
        if (!value) return 'unknown';
        if (isFlagLiteral(ts, value)) return 'flag';
        if (!ts.isIdentifier(value)) return 'unknown';
        const scope = enclosingFunctionBody(ts, setItemCall);
        if (!scope) return 'unknown';
        const passwords = this.passwordDeclarations(scope, this.membersBindingsAt(setItemCall));
        const declaration = declarationOf(ts, value);
        const isPassword =
            declaration !== undefined &&
            passwords.has(declaration) &&
            !this.isReassigned(declaration, value.getSourceFile());
        return isPassword ? 'password' : 'unknown';
    }

    /**
     * Declarations of the identifiers passed as the password (second) argument of the
     * wix-members login()/register() in `scope`. A same-named method of anything else (an
     * analytics SDK, a local module) does not count. Matching declarations, not names, keeps a
     * shadowing variable from counting (symbol follow-up).
     */
    private passwordDeclarations(
        scope: TypeScript.Node,
        members: MembersBindings,
    ): Set<TypeScript.Node> {
        const ts = this.ts;
        const declarations = new Set<TypeScript.Node>();
        this.visit(scope, (node) => {
            if (!ts.isCallExpression(node)) return;
            const call = membersCallName(ts, node.expression, members);
            const password = node.arguments[1];
            if (!call || !isAuthCall(call) || !password || !ts.isIdentifier(password)) return;
            const declaration = declarationOf(ts, password);
            if (declaration) declarations.add(declaration);
        });
        return declarations;
    }

    /** True when any assignment in the file may write to `declaration` (a const never is). */
    private isReassigned(declaration: TypeScript.Identifier, sourceFile: TypeScript.SourceFile) {
        const ts = this.ts;
        if (isConstDeclaration(ts, declaration)) return false;
        let reassigned = false;
        this.visit(sourceFile, (node) => {
            if (reassigned || !ts.isIdentifier(node) || node === declaration) return;
            if (node.text !== declaration.text) return;
            if (!isAssignmentTarget(ts, node) && !isVarRedeclarationWithValue(ts, node)) return;
            reassigned = declarationOf(ts, node) === declaration;
        });
        return reassigned;
    }

    /**
     * The names through which `node` can reach wix-members: imports from the package (functions,
     * namespaces) and, in each enclosing function, a parameter typed `WixMembersContext` or bound
     * to WIX_MEMBERS_CONTEXT by `.withInteractive`.
     */
    private membersBindingsAt(node: TypeScript.Node): MembersBindings {
        const ts = this.ts;
        const sourceFile = node.getSourceFile();
        const imports = membersImports(ts, sourceFile);
        const members: MembersBindings = {
            receivers: new Set(imports.namespaces),
            functions: new Map(imports.functions),
        };
        const interactiveParameters = this.interactiveParametersIn(sourceFile, imports.context);
        for (let current = node.parent; current; current = current.parent) {
            if (!ts.isFunctionLike(current)) continue;
            const body = (current as { body?: TypeScript.Node }).body;
            const interactive = body && interactiveParameters.get(body);
            if (interactive) bindContextName(ts, interactive, members.receivers, members.functions);
            for (const parameter of current.parameters) {
                if (isTypedAs(ts, parameter.type, imports.contextTypes)) {
                    bindContextName(ts, parameter.name, members.receivers, members.functions);
                }
            }
        }
        return members;
    }

    private interactiveParametersIn(
        sourceFile: TypeScript.SourceFile,
        contextName: string | undefined,
    ): Map<TypeScript.Node, TypeScript.BindingName> {
        const parameters = new Map<TypeScript.Node, TypeScript.BindingName>();
        if (!contextName) return parameters;
        this.visit(sourceFile, (node) => {
            const component = this.interactiveContextParameter(node, sourceFile, contextName);
            if (component) parameters.set(component.body, component.parameter);
        });
        return parameters;
    }

    private parse(file: string): TypeScript.SourceFile {
        const kind = file.endsWith('.tsx') ? this.ts.ScriptKind.TSX : this.ts.ScriptKind.TS;
        const text = readSourceText(file);
        return this.ts.createSourceFile(file, text, this.ts.ScriptTarget.Latest, true, kind);
    }

    private visit(node: TypeScript.Node, onNode: (node: TypeScript.Node) => void): void {
        onNode(node);
        this.ts.forEachChild(node, (child) => this.visit(child, onNode));
    }

    private relative(file: string): string {
        return path.relative(this.projectRoot, file).split(path.sep).join('/');
    }
}

interface HelperFunction {
    fn: TypeScript.SignatureDeclaration & { body?: TypeScript.Node };
}

/** Names in a file that reach wix-members: receivers (`x.login`) and functions (`login`). */
interface MembersBindings {
    receivers: Set<string>;
    /** Local name → wix-members method name. */
    functions: Map<string, string>;
}

interface MembersImports {
    namespaces: string[];
    functions: [string, string][];
    contextTypes: Set<string>;
    context: string | undefined;
}

function membersImports(ts: TypeScriptApi, sourceFile: TypeScript.SourceFile): MembersImports {
    const imports: MembersImports = {
        namespaces: [],
        functions: [],
        contextTypes: new Set(),
        context: importedContextName(ts, sourceFile),
    };
    for (const statement of sourceFile.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
            continue;
        if (!MEMBERS_MODULES.has(statement.moduleSpecifier.text)) continue;
        const named = statement.importClause?.namedBindings;
        if (named && ts.isNamespaceImport(named)) imports.namespaces.push(named.name.text);
        if (!named || !ts.isNamedImports(named)) continue;
        for (const element of named.elements) {
            const exported = (element.propertyName ?? element.name).text;
            if (exported === CONTEXT_TYPE_EXPORT) imports.contextTypes.add(element.name.text);
            else imports.functions.push([element.name.text, exported]);
        }
    }
    return imports;
}

function isTypedAs(
    ts: TypeScriptApi,
    type: TypeScript.TypeNode | undefined,
    typeNames: Set<string>,
): boolean {
    return (
        !!type &&
        ts.isTypeReferenceNode(type) &&
        ts.isIdentifier(type.typeName) &&
        typeNames.has(type.typeName.text)
    );
}

function membersCallName(
    ts: TypeScriptApi,
    callee: TypeScript.Expression,
    members: MembersBindings,
): string | undefined {
    if (ts.isIdentifier(callee)) return members.functions.get(callee.text);
    if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        members.receivers.has(callee.expression.text)
    ) {
        return callee.name.text;
    }
    return undefined;
}

function isFlagLiteral(ts: TypeScriptApi, value: TypeScript.Expression): boolean {
    if (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword) {
        return true;
    }
    if (ts.isNumericLiteral(value)) return true;
    if (!ts.isStringLiteral(value) && !ts.isNoSubstitutionTemplateLiteral(value)) return false;
    return /^(true|false|-?\d+(\.\d+)?)$/.test(value.text);
}

function enclosingFunctionBody(
    ts: TypeScriptApi,
    node: TypeScript.Node,
): TypeScript.Node | undefined {
    for (let current = node.parent; current; current = current.parent) {
        if (ts.isFunctionLike(current)) return (current as { body?: TypeScript.Node }).body;
    }
    return undefined;
}

/**
 * The binding identifier `identifier` refers to, resolved by lexical scope from the parse tree
 * alone (no type checker is available). `undefined` for globals and unresolved names, which
 * are then never certain.
 */
function declarationOf(
    ts: TypeScriptApi,
    identifier: TypeScript.Identifier,
): TypeScript.Identifier | undefined {
    for (let scope = identifier.parent; scope; scope = scope.parent) {
        const found = declarationsInScope(ts, scope).find((name) => name.text === identifier.text);
        if (found) return found;
    }
    return undefined;
}

/** Binding identifiers declared directly by `scope` (var is hoisted to its function). */
function declarationsInScope(ts: TypeScriptApi, scope: TypeScript.Node): TypeScript.Identifier[] {
    if (ts.isFunctionLike(scope)) {
        const body = (scope as { body?: TypeScript.Node }).body;
        return [
            ...scope.parameters.flatMap((parameter) => bindingIdentifiers(ts, parameter.name)),
            ...(body ? hoistedVarIdentifiers(ts, body) : []),
        ];
    }
    if (ts.isCatchClause(scope)) {
        const variable = scope.variableDeclaration;
        return variable ? bindingIdentifiers(ts, variable.name) : [];
    }
    if (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) {
        const initializer = scope.initializer;
        return initializer &&
            ts.isVariableDeclarationList(initializer) &&
            isBlockScoped(ts, initializer)
            ? declarationListIdentifiers(ts, initializer)
            : [];
    }
    if (ts.isCaseBlock(scope)) {
        return scope.clauses.flatMap((clause) =>
            variableStatementIdentifiers(ts, clause.statements, { blockScopedOnly: true }),
        );
    }
    if (ts.isBlock(scope)) {
        return variableStatementIdentifiers(ts, scope.statements, { blockScopedOnly: true });
    }
    if (ts.isSourceFile(scope) || ts.isModuleBlock(scope)) {
        return variableStatementIdentifiers(ts, scope.statements, { blockScopedOnly: false });
    }
    return [];
}

/** `var` inside a block or loop belongs to the enclosing function (see hoistedVarIdentifiers). */
function variableStatementIdentifiers(
    ts: TypeScriptApi,
    statements: readonly TypeScript.Statement[],
    { blockScopedOnly }: { blockScopedOnly: boolean },
): TypeScript.Identifier[] {
    return statements.flatMap((statement) =>
        ts.isVariableStatement(statement) &&
        (!blockScopedOnly || isBlockScoped(ts, statement.declarationList))
            ? declarationListIdentifiers(ts, statement.declarationList)
            : [],
    );
}

function isBlockScoped(ts: TypeScriptApi, list: TypeScript.VariableDeclarationList): boolean {
    return (list.flags & ts.NodeFlags.BlockScoped) !== 0;
}

function hoistedVarIdentifiers(ts: TypeScriptApi, body: TypeScript.Node): TypeScript.Identifier[] {
    const found: TypeScript.Identifier[] = [];
    const visit = (node: TypeScript.Node): void => {
        if (ts.isFunctionLike(node)) return;
        if (ts.isVariableDeclarationList(node) && !(node.flags & ts.NodeFlags.BlockScoped)) {
            found.push(...declarationListIdentifiers(ts, node));
        }
        ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return found;
}

function declarationListIdentifiers(
    ts: TypeScriptApi,
    list: TypeScript.VariableDeclarationList,
): TypeScript.Identifier[] {
    return list.declarations.flatMap((declaration) => bindingIdentifiers(ts, declaration.name));
}

function bindingIdentifiers(
    ts: TypeScriptApi,
    name: TypeScript.BindingName,
): TypeScript.Identifier[] {
    if (ts.isIdentifier(name)) return [name];
    return name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : bindingIdentifiers(ts, element.name),
    );
}

function isConstDeclaration(ts: TypeScriptApi, declaration: TypeScript.Identifier): boolean {
    let node: TypeScript.Node = declaration.parent;
    while (
        ts.isBindingElement(node) ||
        ts.isObjectBindingPattern(node) ||
        ts.isArrayBindingPattern(node)
    ) {
        node = node.parent;
    }
    if (!ts.isVariableDeclaration(node)) return false;
    return (node.parent.flags & ts.NodeFlags.Const) !== 0;
}

/**
 * Whether `identifier` may be written: anywhere inside the left side of an assignment
 * (destructuring included), an increment/decrement operand, or a for-in/of target expression.
 * Over-approximating only downgrades an error to the key-name warning.
 */
/** `var x = value` naming a binding that already exists writes to that same binding. */
function isVarRedeclarationWithValue(
    ts: TypeScriptApi,
    identifier: TypeScript.Identifier,
): boolean {
    const declarator = declaratorOfBindingName(ts, identifier);
    return declarator !== undefined && declarator.initializer !== undefined;
}

/** The `var`/`let`/`const` declarator whose name (directly or inside a destructuring pattern) is `identifier`. */
function declaratorOfBindingName(
    ts: TypeScriptApi,
    identifier: TypeScript.Identifier,
): TypeScript.VariableDeclaration | undefined {
    const parent = identifier.parent;
    if (ts.isVariableDeclaration(parent)) return parent.name === identifier ? parent : undefined;
    if (!ts.isBindingElement(parent) || parent.name !== identifier) return undefined;
    let node: TypeScript.Node = parent;
    while (
        ts.isBindingElement(node) ||
        ts.isObjectBindingPattern(node) ||
        ts.isArrayBindingPattern(node)
    ) {
        node = node.parent;
    }
    return ts.isVariableDeclaration(node) ? node : undefined;
}

function isAssignmentTarget(ts: TypeScriptApi, identifier: TypeScript.Identifier): boolean {
    let child: TypeScript.Node = identifier;
    for (let node = identifier.parent; node; child = node, node = node.parent) {
        if (ts.isBinaryExpression(node) && node.left === child) {
            const kind = node.operatorToken.kind;
            if (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment) {
                return true;
            }
        }
        if (
            (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
            (node.operator === ts.SyntaxKind.PlusPlusToken ||
                node.operator === ts.SyntaxKind.MinusMinusToken)
        ) {
            return true;
        }
        if (
            (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
            node.initializer === child
        ) {
            return true;
        }
        if (ts.isStatement(node) || ts.isFunctionLike(node)) return false;
    }
    return false;
}

function isAuthCall(call: string): call is AuthCall {
    return call === 'login' || call === 'register';
}

function importedContextName(
    ts: TypeScriptApi,
    sourceFile: TypeScript.SourceFile,
): string | undefined {
    for (const statement of sourceFile.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
            continue;
        if (!MEMBERS_MODULES.has(statement.moduleSpecifier.text)) continue;
        const named = statement.importClause?.namedBindings;
        if (!named || !ts.isNamedImports(named)) continue;
        const element = named.elements.find(
            (e) => (e.propertyName ?? e.name).text === CONTEXT_EXPORT,
        );
        if (element) return element.name.text;
    }
}

/** Method name → arguments, for every call in a `a().b(x).c(y)` builder chain. */
function builderChain(
    ts: TypeScriptApi,
    expression: TypeScript.Expression,
): Map<string, readonly TypeScript.Expression[]> {
    const chain = new Map<string, readonly TypeScript.Expression[]>();
    let current: TypeScript.Expression = expression;
    while (ts.isCallExpression(current)) {
        const callee = current.expression;
        if (!ts.isPropertyAccessExpression(callee)) break;
        chain.set(callee.name.text, current.arguments);
        current = callee.expression;
    }
    return chain;
}

type FunctionLike = TypeScript.SignatureDeclaration & { body?: TypeScript.Node };

function resolveFunction(
    ts: TypeScriptApi,
    sourceFile: TypeScript.SourceFile,
    argument: TypeScript.Expression | undefined,
): FunctionLike | undefined {
    if (!argument) return;
    if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) return argument;
    if (ts.isIdentifier(argument)) return findTopLevelFunction(ts, sourceFile, argument.text);
}

function findTopLevelFunction(
    ts: TypeScriptApi,
    sourceFile: TypeScript.SourceFile,
    name: string,
): FunctionLike | undefined {
    for (const statement of sourceFile.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
            const init = declaration.initializer;
            if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name || !init)
                continue;
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
        }
    }
}

function bindContextName(
    ts: TypeScriptApi,
    name: TypeScript.BindingName,
    contextNames: Set<string>,
    methodAliases: Map<string, string>,
): void {
    if (ts.isIdentifier(name)) {
        contextNames.add(name.text);
        return;
    }
    if (!ts.isObjectBindingPattern(name)) return;
    for (const element of name.elements) {
        if (!ts.isIdentifier(element.name)) continue;
        const property = element.propertyName;
        const method = property && ts.isIdentifier(property) ? property.text : element.name.text;
        methodAliases.set(element.name.text, method);
    }
}

function resolveModuleFile(base: string): string | undefined {
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
    const stripped = base.replace(/\.js$/, '');
    if (stripped !== base) candidates.push(`${stripped}.ts`, `${stripped}.tsx`);
    return candidates.find((file) => TS_FILE.test(file) && fs.existsSync(file));
}

/** An unreadable file (e.g. a broken symlink) parses as empty. */
function readSourceText(file: string): string {
    return readTextOrUndefined(file) ?? '';
}

function listTsFiles(dir: string): string[] {
    return readDirEntries(dir).flatMap((entry) => {
        if (entry.name === 'node_modules') return [];
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return listTsFiles(full);
        return TS_FILE.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
    });
}

function fingerprint(files: string[]): string {
    return [...new Set(files)]
        .sort()
        .map((file) => `${file}:${modifiedTimeOrUndefined(file) ?? 'missing'}`)
        .join('|');
}
