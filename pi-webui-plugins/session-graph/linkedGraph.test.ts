/** @vitest-environment jsdom */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
/* eslint-disable @typescript-eslint/consistent-type-assertions, @typescript-eslint/require-await, @typescript-eslint/no-non-null-assertion */
import type {
  ActivityRailContext,
  PluginSessionArtifactErrorCode,
  PluginSessionArtifactResult,
  PluginSessionGraphAvailability,
  PluginSessionGraphResolution,
  PluginSessionLink,
  PluginSessionLinkSnapshot,
  PluginSessionLinks,
  PluginSessionProbeResult,
} from "@hyperdreamer/pi-webui/plugin-api";
import { createSessionGraphAvailabilityController } from "../../src/client/src/controllers/sessionGraphAvailabilityController";
import { defineSessionLinkedGraphElement } from "./linkedGraphElement.js";
import { createCachedGraphResolver, resolveLatestGraph } from "./graphResolver.js";
import type { GraphResolution } from "./graphResolver.js";
import {
  CORE_GRAPH_FIXTURES, BUILD_U, BUILD_A, SOURCE_STRING, PIPES, type GraphFixture,
  PM_U, PM_A, PM_SDD_U, PM_SDD_A, LONG_PM_U, LONG_PM_A,
  PM_MINIMAL_FIXTURES, PM_RENDERER_FIXTURES, PM_GROUP_ROW_FIXTURES, PM_SDD_FIXTURES,
  WORKFLOW_ONLY_FIXTURES, N_OVER_N_FIXTURES, ZERO_OVER_ZERO_FIXTURES,
  UNKNOWN_STATUS_FIXTURES, UNKNOWN_STATUS_NEGATIVE_FIXTURES, DETACHED_DEPENDENCY_FIXTURES,
  ADDITIONAL_VARIANT_FIXTURES, LONG_READ_FIXTURES, ALL_GRAPH_FIXTURES, PINNED_FIXTURE_HASHES,
} from "./graphFixtures.testSupport.js";

const F = "f".repeat(64);
const D = "d".repeat(64);
const pmFullRenderTarget = `/abs/state/reports/progress-12-main-${F}-${D}.txt`;
const pmFullRenderLink: PluginSessionLink = {
  id: `file\u0000${pmFullRenderTarget}`,
  target: pmFullRenderTarget,
  label: "Progress graph",
  kind: "file",
  occurrences: 1,
  firstOrdinal: { message: 12, part: 0, match: 0 },
  lastOrdinal: { message: 12, part: 0, match: 0 },
  sessionId: "session-1",
  branchEpoch: 1,
  source: { kind: "assistant" },
  verification: { digest: D, fingerprint: F, ordinal: { message: 12, part: 0, match: 0 } },
};
const pmCitationMessage = `[graph](${pmFullRenderTarget})\nFingerprint: sha256:${F}`;
const nonPmGraphText = BUILD_U;
const extensionlessGraphTarget = "/tmp/latest-graph";
const urlGraphTarget = "https://graphs.example.test/latest";
const graphlessPmNamedText = "A report containing ordinary prose.";
const graphlessSkillDocument = `---
name: writing-plans
---
# Deterministic Writing Plans

Use the progress mechanism to record completed tasks.
The plan may describe a TypeScript union such as "word" | "space".
`;

// Captured from the reported airplay-linux session. The renderer emits the topology row even without lane groups.
const workflowGraphWithTopology = `PM WORKFLOW   graph #23  ·  pm-run-20261228-041457-65c62cd8  ·  epoch 6
────────────────────────────────────────────────────────────────────────────────────────
 ✓ Design ········································································· done
  │
 ✓ Spec ··········································································· done
  │
 ● Plan + manifest ····························································· running
  │
 ○ Lanes ·························································· topology unavailable
  │ topology: none
  │
 ○ Audit ······································································· pending
  │
 ○ Delivery ···································································· pending
  │
────────────────────────────────────────────────────────────────────────────────────────
PROGRESS  no work items yet
! edges unavailable: no manifest parsed
! manifest and ledger lane topology both unavailable
`;

function linkFor(target: string, ordinal: number, kind: "file" | "url" = "file"): PluginSessionLink {
  return {
    id: `${kind}\u0000${target}`,
    target,
    kind,
    occurrences: 1,
    firstOrdinal: { message: ordinal, part: 0, match: 0 },
    lastOrdinal: { message: ordinal, part: 0, match: 0 },
    sessionId: "session-1",
    branchEpoch: 1,
    source: { kind: "assistant" },
  };
}

function snapshotFor(target: string, linkText = target): PluginSessionLinkSnapshot {
  const link = linkFor(target, 1, target.startsWith("http") ? "url" : "file");
  return {
    status: "ready",
    machineId: "local",
    sessionId: "session-1",
    sessionCwd: "/repo",
    messageCount: 2,
    branchEpoch: 1,
    revision: 1,
    links: [{ ...link, target: link.target, label: linkText }],
    truncated: false,
  };
}

function snapshotWith(links: readonly PluginSessionLink[]): PluginSessionLinkSnapshot {
  return { ...snapshotFor(links[0]?.target ?? "/tmp/empty.txt"), links };
}

const graphArtifact = (link: PluginSessionLink, text: string, sha256 = "a".repeat(64)): Extract<PluginSessionArtifactResult, { ok: true }> => ({
  ok: true,
  link,
  text,
  size: new TextEncoder().encode(text).byteLength,
  sha256,
  fetchedAt: "2026-11-22T00:00:00.000Z",
});

const SAME_CACHE_TARGET = "/tmp/progress-graph-same-key";
const SAME_CACHE_METADATA: Readonly<{
  sha256: string;
  size: number;
  modifiedAt: string;
  fetchedAt: string;
}> = {
  sha256: "a".repeat(64),
  size: 4096,
  modifiedAt: "2026-12-27T00:00:00.000Z",
  fetchedAt: "2026-12-27T00:00:01.000Z",
};
const sameCacheLink = linkFor(SAME_CACHE_TARGET, 1);

function sameCacheKey(): string {
  return JSON.stringify([
    SAME_CACHE_TARGET,
    SAME_CACHE_METADATA.sha256,
    SAME_CACHE_METADATA.size,
    SAME_CACHE_METADATA.modifiedAt,
  ]);
}

function sameKeyArtifact(text: string): Extract<PluginSessionArtifactResult, { readonly ok: true }> {
  return { ok: true, link: sameCacheLink, text, ...SAME_CACHE_METADATA };
}

const newerNonGraphLinks = Array.from({ length: 13 }, (_, index) => linkFor(`/tmp/newer-${String(index)}.txt`, 30 - index));
const probeText = vi.fn(async (link: PluginSessionLink) => graphProbe(link, BUILD_U));
const readGraph = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, BUILD_U));

function errorProbe(link: PluginSessionLink, code: PluginSessionArtifactErrorCode): PluginSessionProbeResult {
  return { ok: false, link, text: "", bytes: 0, truncated: false, error: { code, message: code } };
}

function errorRead(link: PluginSessionLink, code: PluginSessionArtifactErrorCode): PluginSessionArtifactResult {
  return { ok: false, link, error: { code, message: code } };
}

function graphProbe(link: PluginSessionLink, text = nonPmGraphText, truncated = false): PluginSessionProbeResult {
  return { ok: true, link, text, bytes: new TextEncoder().encode(text).byteLength, truncated };
}

async function resolveFixture(fixture: GraphFixture): Promise<GraphResolution> {
  const candidate = linkFor(`/tmp/fixture-${fixture.id}`, 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, fixture.text),
    async (link) => graphArtifact(link, fixture.text),
  );
}

async function resolveText(text: string): Promise<GraphResolution> {
  const candidate = linkFor("/tmp/generic-order-case", 1);
  return resolveLatestGraph(
    snapshotWith([candidate]),
    async (link) => graphProbe(link, text),
    async (link) => graphArtifact(link, text),
  );
}

function assertResolverScope(sourceText: string, decisionName: "classifyCompleteArtifact" = "classifyCompleteArtifact"): void {
  const fileName = "/graphResolver.ts";
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => name === fileName ? source : undefined,
    getDefaultLibFileName: () => "",
    writeFile: () => undefined,
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (name) => name === fileName,
    readFile: (name) => name === fileName ? sourceText : undefined,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([fileName], { noLib: true, noResolve: true }, host);
  const checker = program.getTypeChecker();
  assert.equal(program.getSyntacticDiagnostics(source).length, 0, "Scope input must parse");
  const imports: ts.ImportDeclaration[] = [];
  const publicExports: string[] = [];
  const decisionCalls: ts.CallExpression[] = [];
  const forbiddenRoots = new Set([
    "process", "Deno", "Bun", "global", "globalThis", "window", "document", "navigator", "Reflect",
    "self", "location", "top", "parent", "frames", "opener", "localStorage", "sessionStorage", "indexedDB",
    "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "Function", "eval",
    "require", "module", "exports",
  ]);
  const forbiddenMembers = new Set([
    ...forbiddenRoots,
    "constructor", "__proto__", "prototype", "getPrototypeOf", "setPrototypeOf", "getOwnPropertyDescriptor",
    "getOwnPropertyDescriptors", "defineProperty", "defineProperties",
    "readFile", "readFileSync", "writeFile", "writeFileSync", "appendFile", "appendFileSync",
    "open", "openSync", "readdir", "readdirSync", "stat", "statSync", "lstat", "lstatSync",
    "access", "accessSync", "mkdir", "mkdirSync", "rm", "rmSync", "unlink", "unlinkSync",
    "createReadStream", "createWriteStream", "watch", "watchFile",
    "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork",
    "getSession", "lookupSession", "loadSession", "readSession", "getEnvironment", "loadEnvironment",
    "readPmState", "loadPmState", "validateProtocol", "validatePmProtocol", "render", "renderGraph", "renderPmGraph",
  ]);
  const safeGlobals = new Set([
    "undefined", "Infinity", "NaN", "Array", "Boolean", "Error", "JSON", "Map", "Math", "Number",
    "Object", "Promise", "RegExp", "Set", "String",
  ]);
  const orchestration = new Set(["resolveLatestGraph", "createCachedGraphResolver", "resolveGraph"]);
  function inTypePosition(node: ts.Node): boolean {
    for (let current: ts.Node = node.parent; !ts.isSourceFile(current); current = current.parent) {
      if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) return true;
      if (ts.isExpression(current) || ts.isStatement(current)) return false;
    }
    return false;
  }
  function isValueReference(node: ts.Identifier): boolean {
    if (inTypePosition(node)) return false;
    const owner = node.parent;
    if ((ts.isPropertyAccessExpression(owner) && owner.name === node)
      || (ts.isPropertyAssignment(owner) && owner.name === node)
      || (ts.isBindingElement(owner) && (owner.name === node || owner.propertyName === node))
      || ((ts.isVariableDeclaration(owner) || ts.isParameter(owner) || ts.isFunctionDeclaration(owner)
        || ts.isFunctionExpression(owner) || ts.isClassDeclaration(owner) || ts.isMethodDeclaration(owner)) && owner.name === node)
      || ((ts.isBreakStatement(owner) || ts.isContinueStatement(owner) || ts.isLabeledStatement(owner)) && owner.label === node)) return false;
    return true;
  }
  function topLevelFunction(node: ts.Node): string | undefined {
    for (let current: ts.Node = node; !ts.isSourceFile(current); current = current.parent) {
      if (ts.isFunctionDeclaration(current) && ts.isSourceFile(current.parent)) return current.name?.text;
    }
    return undefined;
  }
  function staticString(node: ts.Expression): string | undefined {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = staticString(node.left);
      const right = staticString(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    return undefined;
  }
  function memberName(node: ts.Expression): string | undefined {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) return staticString(node.argumentExpression);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return memberName(node.expression);
    return undefined;
  }
  function isRegExpReceiver(node: ts.Expression, depth = 0): boolean {
    if (depth > 8) return false;
    if (ts.isRegularExpressionLiteral(node)) return true;
    if (ts.isNewExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === "RegExp";
    if (ts.isConditionalExpression(node)) return isRegExpReceiver(node.whenTrue, depth + 1) && isRegExpReceiver(node.whenFalse, depth + 1);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return isRegExpReceiver(node.expression, depth + 1);
    if (!ts.isIdentifier(node)) return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    return declarations.some((declaration) => ts.isVariableDeclaration(declaration)
      && ts.isVariableDeclarationList(declaration.parent)
      && (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      && declaration.initializer !== undefined
      && isRegExpReceiver(declaration.initializer, depth + 1));
  }
  function permittedRegexExec(node: ts.Expression): boolean {
    return (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && memberName(node) === "exec" && isRegExpReceiver(node.expression);
  }
  const visit = (node: ts.Node): void => {
    assert.equal(ts.isImportEqualsDeclaration(node), false, "Forbidden import-equals");
    assert.equal(ts.isImportTypeNode(node), false, "Forbidden import-type module access");
    assert.equal(ts.isExportDeclaration(node), false, "Forbidden re-export");
    assert.equal(ts.isExportAssignment(node), false, "Forbidden export assignment");
    assert.equal(ts.isModuleDeclaration(node), false, "Forbidden namespace or ambient module");
    assert.notEqual(node.kind, ts.SyntaxKind.ThisKeyword, "Forbidden reflective this access");
    assert.equal(ts.isMetaProperty(node), false, "Forbidden runtime meta-property");
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    assert.equal(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) ?? false, false, "Forbidden ambient declaration");
    assert.equal(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ?? false, false, "Forbidden default export");
    if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true) {
      assert.ok(ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node), "Unexpected public declaration kind");
      assert.ok(node.name !== undefined && ts.isSourceFile(node.parent), "Forbidden anonymous or nested public declaration");
      if (ts.isTypeAliasDeclaration(node)) assert.equal(node.type.getText(source), "PluginSessionGraphResolution", "Public alias changed");
      publicExports.push(`${ts.isTypeAliasDeclaration(node) ? "type" : "function"}:${node.name.text}`);
    }
    if (ts.isImportDeclaration(node)) {
      imports.push(node);
      return;
    }
    if (ts.isIdentifier(node) && !inTypePosition(node)) {
      const regexExecName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && permittedRegexExec(node.parent);
      assert.equal(forbiddenMembers.has(node.text) && !regexExecName, false, `Forbidden runtime identifier ${node.text}`);
      if (isValueReference(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        assert.ok(safeGlobals.has(node.text) || (symbol?.declarations?.length ?? 0) > 0, `Forbidden ambient runtime reference ${node.text}`);
        if (orchestration.has(node.text)) {
          assert.ok(orchestration.has(topLevelFunction(node) ?? ""), `Forbidden classifier access to resolver orchestration ${node.text}`);
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = memberName(node);
      if (name !== undefined) assert.equal(forbiddenMembers.has(name) && !permittedRegexExec(node), false, `Forbidden runtime member ${name}`);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      assert.notEqual(node.expression.kind, ts.SyntaxKind.ImportKeyword, "Forbidden dynamic import");
      const name = memberName(node.expression);
      if (name !== undefined) assert.equal(forbiddenMembers.has(name) && !permittedRegexExec(node.expression), false, `Forbidden integration call or construction ${name} in ${node.expression.getText(source)}`);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === decisionName) decisionCalls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.equal(imports.length, 1, "Only the existing type import is admitted");
  const declaration = imports[0];
  assert.ok(declaration !== undefined && ts.isStringLiteral(declaration.moduleSpecifier));
  assert.equal(declaration.moduleSpecifier.text, "@hyperdreamer/pi-webui/plugin-api", "Forbidden runtime module import");
  const clause = declaration.importClause;
  assert.ok(clause?.phaseModifier === ts.SyntaxKind.TypeKeyword && clause.name === undefined, "Forbidden value import");
  assert.ok(clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings));
  for (const item of clause.namedBindings.elements) assert.equal(item.propertyName, undefined, "Import aliases are forbidden");
  assert.deepEqual(clause.namedBindings.elements.map((item) => item.name.text).sort(), [
    "PluginSessionArtifactErrorCode", "PluginSessionArtifactResult", "PluginSessionGraphResolution",
    "PluginSessionLink", "PluginSessionLinkSnapshot", "PluginSessionLinks", "PluginSessionProbeOptions", "PluginSessionProbeResult",
  ].sort());
  assert.deepEqual(publicExports.sort(), ["function:createCachedGraphResolver", "function:resolveLatestGraph", "type:GraphResolution"]);
  assert.equal(decisionCalls.length, 1);
  const argument = decisionCalls[0]?.arguments[0];
  assert.ok(argument !== undefined && ts.isPropertyAccessExpression(argument));
  assert.equal(argument.name.text, "text");
  assert.ok(ts.isIdentifier(argument.expression) && argument.expression.text === "artifact");
  const classifier = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "classifyCompleteArtifact");
  assert.ok(classifier !== undefined && ts.isFunctionDeclaration(classifier));
  assert.equal(classifier.parameters.length, 1);
  const parameter = classifier.parameters.at(0);
  assert.ok(parameter !== undefined);
  assert.equal(parameter.name.getText(source), "text");
  assert.equal(parameter.type?.kind, ts.SyntaxKind.StringKeyword);
  assert.equal(classifier.type?.kind, ts.SyntaxKind.BooleanKeyword);
}

const RUNTIME_INTEGRATION_CONTROLS: readonly (readonly [string, string])[] = [
  ["static runtime module import", 'import { readFileSync as load } from "node:fs"; void load;'],
  ["runtime plugin API import", 'import * as pluginRuntime from "@hyperdreamer/pi-webui/plugin-api"; void pluginRuntime;'],
  ["import-equals require", 'import fs = require("node:fs"); void fs;'],
  ["import-type module access", 'type Runtime = typeof import("node:fs");'],
  ["require runtime module", 'require("node:fs");'],
  ["aliased require", 'const loadRuntime = require; loadRuntime("node:child_process");'],
  ["dynamic runtime import", 'void import("node:fs/promises");'],
  ["nested dynamic import", 'async function hiddenImport() { return await import("node:child_process"); }'],
  ["WebSocket call", 'WebSocket("ws://example.test");'],
  ["WebSocket construction", 'new WebSocket("ws://example.test");'],
  ["aliased WebSocket construction", 'const Socket = WebSocket; new Socket("ws://example.test");'],
  ["XMLHttpRequest call", 'XMLHttpRequest();'],
  ["XMLHttpRequest construction", 'new XMLHttpRequest();'],
  ["EventSource call", 'EventSource("https://example.test");'],
  ["EventSource construction", 'new EventSource("https://example.test");'],
  ["Function call", 'Function("return 1")();'],
  ["Function construction", 'new Function("return 1")();'],
  ["aliased Function", 'const execute = Function; execute("return 1")();'],
  ["eval call", 'eval("1");'],
  ["indirect eval", '(0, eval)("1");'],
  ["aliased eval", 'const execute = eval; execute("1");'],
  ["fetch call", 'void fetch("https://example.test");'],
  ["fetch construction", 'new fetch("https://example.test");'],
  ["aliased fetch", 'const request = fetch; void request("https://example.test");'],
  ["filesystem API call", 'readFileSync("/tmp/pm-state");'],
  ["filesystem member call", 'fs.promises.readFile("/tmp/pm-state");'],
  ["aliased filesystem member", 'const load = fs["readFileSync"]; load("/tmp/pm-state");'],
  ["filesystem stream construction", 'new filesystem.ReadStream("/tmp/pm-state");'],
  ["child-process API call", 'execFile("pm", []);'],
  ["child-process exec call", 'exec("pm");'],
  ["child-process computed exec call", 'const shell = { exec: () => 0 }; shell["exec"]("pm");'],
  ["child-process member call", 'childProcess.spawn("pm", []);'],
  ["aliased child-process member", 'const launch = childProcess["fork"]; launch("pm");'],
  ["environment access", 'void process.env;'],
  ["aliased environment access", 'const environment = process; void environment["env"];'],
  ["environment API call", 'getEnvironment();'],
  ["session API call", 'lookupSession("session-1");'],
  ["session member call", 'sessionApi.getSession("session-1");'],
  ["aliased session API", 'const lookup = sessionApi["loadSession"]; lookup("session-1");'],
  ["PM package import", 'import * as pm from "@pi/project-manager"; void pm;'],
  ["PM package require", 'require("@pi/project-manager");'],
  ["PM package dynamic import", 'void import("@pi/project-manager");'],
  ["PM protocol call", 'validatePmProtocol({});'],
  ["PM protocol construction", 'new PmProtocol();'],
  ["PM renderer member call", 'pmRenderer.renderPmGraph({});'],
  ["PM state call", 'loadPmState();'],
  ["globalThis member access", 'globalThis.fetch("https://example.test");'],
  ["aliased globalThis", 'const root = globalThis; root["fetch"]("https://example.test");'],
  ["globalThis computed access", 'new globalThis["WebSocket"]("ws://example.test");'],
  ["window member access", 'window.fetch("https://example.test");'],
  ["aliased window", 'const root = window; new root["XMLHttpRequest"]();'],
  ["document member access", 'document.createElement("script");'],
  ["aliased document", 'const root = document; root["write"]("<script></script>");'],
  ["navigator member access", 'navigator.sendBeacon("https://example.test");'],
  ["aliased navigator", 'const root = navigator; root["sendBeacon"]("https://example.test");'],
  ["Reflect member access", 'Reflect.get({}, "fetch");'],
  ["aliased Reflect", 'const reflection = Reflect; reflection["get"]({}, "fetch");'],
  ["reflective global this", '(function () { return this; })();'],
  ["constructor escape", '({}).constructor.constructor("return globalThis")();'],
  ["computed constructor escape", '({})["con" + "structor"]("return globalThis")();'],
  ["runtime import meta", 'void import.meta.env;'],
  ["undeclared runtime bridge", 'runtimeBridge.connect();'],
  ["ambient runtime bridge", 'declare const runtimeBridge: { connect(): void }; runtimeBridge.connect();'],
  ["classifier orchestration reference", 'function hiddenClassifier() { return resolveLatestGraph; }'],
  ["extra public function", 'export function classifyPublic(text: string): boolean { return text.length > 0; }'],
  ["extra public value", 'export const runtimeIntegration = 1;'],
  ["extra public class", 'export class RuntimeIntegration {}'],
  ["extra public type", 'export type RuntimeIntegration = string;'],
  ["re-export", 'export { resolveLatestGraph as exposedResolver };'],
  ["default export", 'export default function exposedResolver() {}'],
];

it("keeps the resolver private and free of runtime integrations", () => {
  assertResolverScope(readFileSync(new NodeURL("./graphResolver.ts", import.meta.url), "utf8"));
});

it.each(RUNTIME_INTEGRATION_CONTROLS)("rejects the classifier scope negative control for %s", (_name, addition) => {
  const source = readFileSync(new NodeURL("./graphResolver.ts", import.meta.url), "utf8");
  assertResolverScope(source);
  const mutated = `${source}\n${addition}\n`;
  const parsed = ts.createSourceFile("scope-negative.ts", mutated, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(ts.transpileModule(mutated, { compilerOptions: { target: ts.ScriptTarget.ESNext }, reportDiagnostics: true }).diagnostics?.length ?? 0, 0);
  assert.ok(parsed.statements.length > 0);
  assert.throws(() => { assertResolverScope(mutated); }, { code: "ERR_ASSERTION" });
  assertResolverScope(source);
});

defineSessionLinkedGraphElement();

type SessionLinkedGraphTestElement = HTMLElement & {
  context?: ActivityRailContext;
};

function readyGraphResolution(link: PluginSessionLink = pmFullRenderLink, text = BUILD_U): PluginSessionGraphResolution {
  return {
    status: "ready",
    link,
    text,
    artifact: graphArtifact(link, text),
    title: "latest graph",
  };
}

function mountProjectedGraph(
  sessionGraphResolution: PluginSessionGraphAvailability,
  host: { refreshSessionGraph?: () => Promise<void> } = { refreshSessionGraph: vi.fn(async () => undefined) },
  sessionLinks?: PluginSessionLinks,
): { element: SessionLinkedGraphTestElement; host: typeof host } {
  const element = document.createElement("session-linked-graph") as SessionLinkedGraphTestElement;
  element.context = {
    state: { selectedSession: { id: "session-1" } },
    host,
    sessionGraphResolution,
    ...(sessionLinks === undefined ? {} : { sessionLinks }),
  } as unknown as ActivityRailContext;
  document.body.append(element);
  return { element, host };
}

async function settleGraphElement(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function createAvailabilityLinks(initial: PluginSessionLinkSnapshot): PluginSessionLinks & { publish(next: PluginSessionLinkSnapshot): void } {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: async () => undefined,
    probe: probeText,
    read: readGraph,
    publish(next) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

const graphControllerTarget = {
  machineId: "local",
  projectId: "project-1",
  workspaceId: "workspace-1",
  workspacePath: "/repo",
  sessionId: "session-1",
  archived: false,
};

async function waitForGraphController(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("session-linked-graph host projection", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("preserves focus and scroll across timestamp-only artifact revalidation", () => {
    const first = readyGraphResolution();
    const artifact = first.artifact;
    if (artifact?.ok !== true) throw new Error("Expected a ready artifact");
    const { element } = mountProjectedGraph({ status: "ready", resolution: first });
    const frame = element.shadowRoot?.querySelector<HTMLElement>(".graph-frame");
    const copy = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]");
    if (frame === null || frame === undefined || copy === null || copy === undefined) throw new Error("Expected graph controls");
    frame.scrollLeft = 47;
    copy.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: {
        status: "ready",
        resolution: { ...first, artifact: { ...artifact, fetchedAt: "2026-11-22T00:00:30.000Z" } },
      },
    } as unknown as ActivityRailContext;

    expect(element.shadowRoot?.querySelector(".graph-frame")).toBe(frame);
    expect(frame.scrollLeft).toBe(47);
    expect(element.shadowRoot?.activeElement).toBe(copy);
  });

  it.each(["scan-budget", "journal-overflow"] as const)("keeps graphless incomplete source state visible for %s", async (reason) => {
    const source = { ...snapshotWith([]), status: "incomplete" as const, incompleteReason: reason };
    const links = createAvailabilityLinks(source);
    const controller = createSessionGraphAvailabilityController();
    controller.setTarget(graphControllerTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: false, documentVisible: true });
    await waitForGraphController();

    const host = { refreshSessionGraph: vi.fn(async () => undefined) };
    const { element } = mountProjectedGraph(controller.snapshot(), host);
    expect(element.shadowRoot?.textContent).toContain("Graph search incomplete");
    expect(element.shadowRoot?.textContent).toContain(reason);
    const refresh = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
    expect(refresh).not.toBeNull();
    refresh?.click();
    await settleGraphElement();
    expect(host.refreshSessionGraph).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("renders the newest workflow-only topology graph after skipping a newer skill document", async () => {
    const newerUnreadable = linkFor("/tmp/missing-report.txt", 843);
    const skill = { ...linkFor("/skills/writing-plans/SKILL.md", 842), source: { kind: "tool" as const, toolName: "read" } };
    const latest = { ...linkFor("/reports/progress-graph-23.txt", 839), source: { kind: "custom" as const } };
    const older = linkFor("/reports/progress-graph-22.txt", 838);
    const source: PluginSessionLinkSnapshot = {
      ...snapshotWith([older, latest, skill, newerUnreadable]),
      status: "incomplete",
      incompleteReason: "scan-budget",
      truncated: true,
      messageCount: 844,
    };
    const textFor = (candidate: PluginSessionLink): string => candidate === skill
      ? graphlessSkillDocument
      : candidate === latest ? workflowGraphWithTopology : BUILD_U;
    const read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, textFor(candidate)));
    const links: PluginSessionLinks = {
      ...createAvailabilityLinks(source),
      probe: async (candidate) => candidate === newerUnreadable
        ? errorProbe(candidate, "not-found")
        : graphProbe(candidate, textFor(candidate)),
      read,
    };
    const controller = createSessionGraphAvailabilityController();
    try {
      controller.setTarget(graphControllerTarget, links);
      controller.setOwners({ railVisible: true, dialogVisible: true, documentVisible: true });
      await vi.waitFor(() => {
        expect(controller.snapshot()).toMatchObject({
          status: "ready",
          resolution: {
            status: "ready",
            link: { target: "/reports/progress-graph-23.txt" },
            text: workflowGraphWithTopology,
            title: "latest readable graph",
          },
          sourceSnapshot: { status: "incomplete", incompleteReason: "scan-budget" },
        });
      });
      const { element } = mountProjectedGraph(controller.snapshot());
      expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(workflowGraphWithTopology);
      expect(element.shadowRoot?.textContent).toContain("Search incomplete");
      expect(element.shadowRoot?.textContent).not.toContain("# Deterministic Writing Plans");
      expect(read.mock.calls.map(([candidate]) => candidate.target)).toEqual([
        "/skills/writing-plans/SKILL.md",
        "/reports/progress-graph-23.txt",
      ]);
    } finally {
      controller.dispose();
    }
  });

  it("shows a source error while retaining the last resolved graph", async () => {
    const links = createAvailabilityLinks(snapshotFor(pmFullRenderTarget));
    const elementHolder: { current?: SessionLinkedGraphTestElement } = {};
    const controllerHolder: { current?: ReturnType<typeof createSessionGraphAvailabilityController> } = {};
    const host = {
      refreshSessionGraph: () => controllerHolder.current?.refresh() ?? Promise.resolve(),
    };
    const controller = createSessionGraphAvailabilityController({
      onChange: (projection) => {
        const element = elementHolder.current;
        if (element !== undefined) {
          element.context = {
            state: { selectedSession: { id: "session-1" } },
            host,
            sessionGraphResolution: projection,
          } as unknown as ActivityRailContext;
        }
      },
    });
    controllerHolder.current = controller;
    controller.setTarget(graphControllerTarget, links);
    controller.setOwners({ railVisible: true, dialogVisible: false, documentVisible: true });
    await waitForGraphController();
    expect(controller.snapshot()).toMatchObject({ status: "ready", resolution: { status: "ready" } });

    const { element } = mountProjectedGraph(controller.snapshot(), host);
    elementHolder.current = element;
    links.publish({ ...snapshotFor(pmFullRenderTarget), status: "error", revision: 2, error: "Session links unavailable." });

    expect(controller.snapshot()).toMatchObject({ status: "error", resolution: { status: "ready" } });
    expect(element.shadowRoot?.querySelector('[role="alert"]')?.textContent).toContain("Progress graph unavailable");
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toContain("PROGRESS done: 3/4");
    controller.dispose();
  });

  it.each([
    ["empty", { status: "empty", resolution: { status: "empty" } }],
    ["error", { status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }],
    ["incomplete", { status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }],
  ] as const)("moves focus to a stable heading when a ready graph becomes %s", (_name, projection) => {
    const { element } = mountProjectedGraph({ status: "ready", resolution: readyGraphResolution(linkFor(urlGraphTarget, 2, "url")) });
    const open = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    if (open === null || open === undefined) throw new Error("Expected URL action");
    open.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: projection as PluginSessionGraphAvailability,
    } as unknown as ActivityRailContext;

    const heading = element.shadowRoot?.querySelector<HTMLElement>("[data-graph-heading]");
    expect(heading).not.toBeNull();
    expect(heading?.getAttribute("tabindex")).toBe("-1");
    expect(element.shadowRoot?.activeElement).toBe(heading);
  });

  it("renders every shared resolution state and delegates Refresh to the host", async () => {
    const cases: readonly [PluginSessionGraphAvailability, string, boolean][] = [
      [{ status: "idle" }, "Select a session", false],
      [{ status: "loading" }, "Loading progress graph", false],
      [{ status: "empty", resolution: { status: "empty" } }, "No progress graph found", false],
      [{ status: "error", resolution: { status: "error", error: { code: "unavailable", message: "unavailable" } } }, "Progress graph unavailable", true],
      [{ status: "incomplete", resolution: { status: "incomplete", incompleteReason: "read-budget" } }, "Graph search incomplete", true],
      [{ status: "ready", resolution: readyGraphResolution() }, "PROGRESS done: 3/4", true],
    ];

    for (const [projection, expectedText, refreshable] of cases) {
      const refreshSessionGraph = vi.fn(async () => undefined);
      const { element } = mountProjectedGraph(projection, { refreshSessionGraph });
      await settleGraphElement();
      expect(element.shadowRoot?.textContent).toContain(expectedText);
      const refresh = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
      expect(refresh !== null).toBe(refreshable);
      refresh?.click();
      await settleGraphElement();
      expect(refreshSessionGraph).toHaveBeenCalledTimes(refreshable ? 1 : 0);
      element.remove();
    }
  });

  it("keeps the element presentation-only and renders the exact empty copy", async () => {
    const snapshot = vi.fn(() => snapshotFor(pmFullRenderTarget));
    const subscribe = vi.fn(() => () => undefined);
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => graphProbe(candidate, BUILD_U));
    const read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, BUILD_U));
    const links = { snapshot, subscribe, refresh: vi.fn(async () => undefined), probe, read } as unknown as PluginSessionLinks;
    const refreshSessionGraph = vi.fn(async () => undefined);
    const { element } = mountProjectedGraph({ status: "ready", resolution: readyGraphResolution() }, { refreshSessionGraph }, links);
    expect(snapshot).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    element.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
    await settleGraphElement();
    expect(refreshSessionGraph).toHaveBeenCalledOnce();
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);

    const empty = mountProjectedGraph({ status: "empty", resolution: { status: "empty" } });
    expect(empty.element.shadowRoot?.querySelector(".empty-state h2")?.textContent).toBe("No progress graph found");
    expect(empty.element.shadowRoot?.querySelector(".empty-state p")?.textContent).toBe("Linked artifacts did not contain a graph.");
    expect(empty.element.shadowRoot?.textContent).not.toContain("import sys");
    expect(empty.element.shadowRoot?.textContent).not.toContain("Build progress");
  });

  it("rejects resolver ownership in the graph element source", () => {
    const source = readFileSync(new NodeURL("./linkedGraphElement.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/resolveLatestGraph|sessionLinks\.(?:probe|read|snapshot)/u);
  });

  it("keeps the graph layout and supported theme tokens", () => {
    const { element } = mountProjectedGraph({ status: "ready", resolution: readyGraphResolution() });
    const style = element.shadowRoot?.querySelector("style")?.textContent ?? "";
    expect(style).toContain("background: var(--pi-bg)");
    expect(style).toContain("border: 1px solid var(--pi-border-muted)");
    expect(style).toContain("color: var(--pi-text)");
    expect(style).toMatch(/linear-gradient\([^)]*var\(--pi-bg\)/u);
    expect(style).not.toMatch(/--surface-raised|--text-primary|--text-secondary|--text-warning|--text-danger/u);
    expect(element.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(element.shadowRoot?.querySelector("pre")?.style.whiteSpace).toBe("pre");
    expect(style).toContain("overflow-x: auto");
    expect(style).toContain("grid-template-columns: minmax(190px, 212px)");
    expect(style).toContain("@media (max-width: 719px)");
  });

  it("preserves focus and graph-frame scroll when an unchanged graph is republished", () => {
    const projection = { status: "ready" as const, resolution: readyGraphResolution() };
    const { element } = mountProjectedGraph(projection);
    const graphFrame = element.shadowRoot?.querySelector<HTMLElement>(".graph-frame");
    const copy = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-copy-path]");
    if (graphFrame === null || graphFrame === undefined || copy === null || copy === undefined) throw new Error("Expected graph controls");
    graphFrame.scrollLeft = 47;
    copy.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: { status: "loading", resolution: projection.resolution },
    } as unknown as ActivityRailContext;

    expect(element.shadowRoot?.querySelector<HTMLElement>(".graph-frame")).toBe(graphFrame);
    expect(graphFrame.scrollLeft).toBe(47);
    expect(element.shadowRoot?.activeElement).toBe(copy);
  });

  it("focuses the graph heading when a changed graph removes the focused action", () => {
    const urlResolution = readyGraphResolution(linkFor(urlGraphTarget, 2, "url"));
    const { element } = mountProjectedGraph({ status: "ready", resolution: urlResolution });
    const open = element.shadowRoot?.querySelector<HTMLButtonElement>("[data-open-url]");
    if (open === null || open === undefined) throw new Error("Expected URL action");
    open.focus();

    element.context = {
      state: { selectedSession: { id: "session-1" } },
      host: { refreshSessionGraph: vi.fn(async () => undefined) },
      sessionGraphResolution: { status: "ready", resolution: readyGraphResolution() },
    } as unknown as ActivityRailContext;

    const heading = element.shadowRoot?.querySelector<HTMLElement>("[data-graph-heading]");
    expect(heading).not.toBeNull();
    expect(element.shadowRoot?.activeElement).toBe(heading);
    expect(heading?.getAttribute("tabindex")).toBe("-1");
  });
});

describe("complete PM graph compatibility", () => {
  const noMetadataPmCases = [
    ["unnumbered ASCII", "PM WORKFLOW\n [x] Design done\n    |\n [>] Spec running\n    |\n", "ready"],
    ["numbered Unicode", "PM WORKFLOW   graph #8\n ✓ Design done\n  │\n ● Spec running\n  │\n", "ready"],
    ["numbered ASCII", "PM WORKFLOW   graph #8\n [x] Design done\n    |\n [>] Spec running\n    |\n", "ready"],
    ["zero-padded positive graph number", "PM WORKFLOW   graph #0008\n ✓ Design done\n  │\n ● Spec running\n  │\n", "ready"],
    ["zero graph number", "PM WORKFLOW   graph #0000\n ✓ Design done\n  │\n ● Spec running\n  │\n", "empty"],
  ] satisfies readonly (readonly [string, string, "ready" | "empty"])[];
  const mixedOrAmbiguousPmCases = [
    ["later ASCII status", "PM WORKFLOW\n ✓ Design done\n  │\n [>] Spec running\n  │\n", "empty"],
    ["later ASCII rail", "PM WORKFLOW\n ✓ Design done\n  |\n ● Spec running\n  │\n", "empty"],
    ["ambiguous first structural line", "PM WORKFLOW\n  │|\n ✓ Design done\n  │\n ● Spec running\n  │\n", "empty"],
  ] satisfies readonly (readonly [string, string, "ready" | "empty"])[];

  function fixtureById(id: string): GraphFixture {
    const fixture = ALL_GRAPH_FIXTURES.find((candidate) => candidate.id === id);
    if (fixture === undefined) throw new Error(`Missing pinned fixture ${id}`);
    return fixture;
  }

  async function expectFixtures(ids: readonly string[], expected: "ready" | "empty"): Promise<void> {
    for (const id of ids) {
      const fixture = fixtureById(id);
      expect(fixture.expected).toBe(expected);
      expect((await resolveFixture(fixture)).status, id).toBe(expected);
    }
  }

  it("selects Unicode from the unnumbered TWO-MILESTONES heading", async () => {
    await expectFixtures(["TWO-MILESTONES"], "ready");
  });

  it("selects a PM character set from structural lines when heading metadata is absent", async () => {
    for (const [name, text, expected] of noMetadataPmCases) expect((await resolveText(text)).status, name).toBe(expected);
  });

  it("rejects mixed or ambiguous PM structural character sets", async () => {
    for (const [name, text, expected] of mixedOrAmbiguousPmCases) expect((await resolveText(text)).status, name).toBe(expected);
  });

  it.each(noMetadataPmCases)("selects the absent-metadata character set for %s", async (_name, text, expected) => {
    expect((await resolveText(text)).status).toBe(expected);
  });

  it.each(mixedOrAmbiguousPmCases)("rejects mixed or ambiguous character sets for %s", async (_name, text, expected) => {
    expect((await resolveText(text)).status).toBe(expected);
  });

  it.each([
    ...PM_MINIMAL_FIXTURES, ...PM_RENDERER_FIXTURES, ...PM_GROUP_ROW_FIXTURES, ...PM_SDD_FIXTURES,
    ...WORKFLOW_ONLY_FIXTURES, ...N_OVER_N_FIXTURES, ...ZERO_OVER_ZERO_FIXTURES,
    ...UNKNOWN_STATUS_FIXTURES, ...UNKNOWN_STATUS_NEGATIVE_FIXTURES, ...DETACHED_DEPENDENCY_FIXTURES,
    ...ADDITIONAL_VARIANT_FIXTURES, ...LONG_READ_FIXTURES,
  ])("classifies complete PM fixture $id with its pinned expected status", async ({ text, expected }) => {
    const result = await resolveText(text);
    expect(result.status).toBe(expected);
    if (expected === "ready") expect(result.text).toBe(text);
    else expect(result).toEqual({ status: "empty" });
  });

  it.each(PM_GROUP_ROW_FIXTURES)("enforces the PM group-row grammar for $id", async ({ id, text, expected }) => {
    expect(createHash("sha256").update(new TextEncoder().encode(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
    const result = await resolveText(text);
    if (expected === "empty") expect(result).toEqual({ status: "empty" });
    else {
      expect(result.status).toBe("ready");
      expect(result.text).toBe(text);
    }
  });

  it("uses the header separator when PM metadata is present", async () => {
    expect((await resolveText(PM_U)).status).toBe("ready");
    expect((await resolveText(PM_A)).status).toBe("ready");
    expect(await resolveText(PM_U.replace("  ·  pm-run-demo", "  |  pm-run-demo"))).toEqual({ status: "empty" });
    expect(await resolveText(PM_A.replace("  |  pm-run-demo", "  ·  pm-run-demo"))).toEqual({ status: "empty" });
  });

  describe("workflow-only topology metadata", () => {
    const cases = WORKFLOW_ONLY_FIXTURES.map(({ id, text }) => {
      const ascii = id.startsWith("WF-A-");
      const rail = ascii ? "    |" : "  │";
      const suffix = id.endsWith("TOPOLOGY-UNAVAILABLE") ? "topology unavailable" : "no lanes derived yet";
      const topologyLine = `${rail} topology: ${suffix === "topology unavailable" ? "none" : "manifest"}`;
      return { id, rail, topologyLine, text: text.replace(`${suffix}\n`, `${suffix}\n${topologyLine}\n`) };
    });

    it("accepts the complete graph captured from the active airplay-linux session", async () => {
      const result = await resolveText(workflowGraphWithTopology);
      expect(result.status).toBe("ready");
      expect(result.text).toBe(workflowGraphWithTopology);
    });

    it.each(cases)("accepts the renderer topology row in $id", async ({ text }) => {
      const result = await resolveText(text);
      expect(result.status).toBe("ready");
      expect(result.text).toBe(text);
    });

    it.each(cases)("preserves BOM, CRLF, and an outer text fence for $id", async ({ text }) => {
      const artifact = `\uFEFF\`\`\`text\r\n${text.replaceAll("\n", "\r\n")}\`\`\`\r\n`;
      const result = await resolveText(artifact);
      expect(result.status).toBe("ready");
      expect(result.text).toBe(artifact);
    });

    const malformedCases = cases.flatMap(({ id, text, rail, topologyLine }) => [
      { name: `${id} empty topology name`, text: text.replace(topologyLine, `${rail} topology: `) },
      { name: `${id} blank topology name`, text: text.replace(topologyLine, `${rail} topology:    `) },
      { name: `${id} incorrect indentation`, text: text.replace(topologyLine, ` ${topologyLine}`) },
      { name: `${id} mixed character sets`, text: text.replace(topologyLine, `${rail === "  │" ? "    |" : "  │"} topology: none`) },
      { name: `${id} duplicate topology row`, text: text.replace(topologyLine, `${topologyLine}\n${topologyLine}`) },
      { name: `${id} missing separator rail`, text: text.replace(`${topologyLine}\n${rail}\n`, `${topologyLine}\n`) },
      { name: `${id} misplaced topology row`, text: text.replace(`${topologyLine}\n${rail}\n`, `${rail}\n${topologyLine}\n`) },
      { name: `${id} unexpected lane group`, text: text.replace(topologyLine, `${topologyLine}\n${rail === "  │" ? "  └─ ○ lane unexpected 0/1 [░░░░░░░░░░] 0% pending" : "    +- [ ] lane unexpected 0/1 [----------] 0% pending"}`) },
      { name: `${id} source suffix`, text: `${text}const status = "progress";\n` },
    ]);

    it.each(malformedCases)("rejects $name", async ({ text }) => {
      expect(await resolveText(text)).toEqual({ status: "empty" });
    });

    it.each([
      ["Unicode", "PM WORKFLOW\n ✓ Design done\n  │\n ○ Lanes topology unavailable\n  │ topology: none\n  │\n───\nPROGRESS  no work items yet\n", "  │", "───"],
      ["ASCII", "PM WORKFLOW\n [x] Design done\n    |\n [ ] Lanes no lanes derived yet\n    | topology: manifest\n    |\n---\nPROGRESS  no work items yet\n", "    |", "---"],
    ] as const)("requires the workflow-only Lanes closing rail in a minimal %s graph", async (_name, text, rail, rule) => {
      expect((await resolveText(text)).status).toBe("ready");
      const missingRail = text.replace(`\n${rail}\n${rule}\n`, `\n${rule}\n`);
      expect(await resolveText(missingRail)).toEqual({ status: "empty" });
    });

    it("rejects topology metadata attached to another milestone", async () => {
      const text = workflowGraphWithTopology
        .replace("  │ topology: none\n", "")
        .replace(" ✓ Spec", "  │ topology: none\n ✓ Spec");
      expect(await resolveText(text)).toEqual({ status: "empty" });
    });
  });

  it("rejects progress mentions in linked skill documents", async () => {
    const link = linkFor("/skills/writing-plans/SKILL.md", 842);
    expect(await resolveLatestGraph(
      snapshotWith([link]),
      async (candidate) => graphProbe(candidate, graphlessSkillDocument),
      async (candidate) => graphArtifact(candidate, graphlessSkillDocument),
    )).toEqual({ status: "empty" });
  });

  it("accepts the literal n/n workflow summaries", async () => {
    await expectFixtures(["WF-U-N-TASKS", "WF-A-N-TASKS"], "ready");
  });

  it("rejects numeric 0/0 where the signed-off n/n summary is required", async () => {
    await expectFixtures(ZERO_OVER_ZERO_FIXTURES.map(({ id }) => id), "empty");
  });

  it("rejects three- and four-space unknown-status continuations", async () => {
    await expectFixtures(UNKNOWN_STATUS_NEGATIVE_FIXTURES.filter(({ id }) => /(?:THREE|FOUR)-SPACES$/u.test(id)).map(({ id }) => id), "empty");
  });

  it("rejects an unknown-status continuation after an unrelated line", async () => {
    await expectFixtures(["WF-U-UNKNOWN-AFTER-UNRELATED-LINE"], "empty");
  });

  it("rejects detached dependency continuations with wrong indentation", async () => {
    await expectFixtures(DETACHED_DEPENDENCY_FIXTURES.filter(({ expected }) => expected === "empty").map(({ id }) => id), "empty");
  });

  it("keeps the wrapped final diagnostic note owned by the note", async () => {
    await expectFixtures(["PM-U-WRAPPED-FINAL-NOTE"], "ready");
  });

  it("rejects a workflow suffix moved from Lanes to Design", async () => {
    await expectFixtures(["WF-U-SUFFIX-ON-DESIGN", "WF-A-SUFFIX-ON-DESIGN"], "empty");
  });

  it("rejects unrecognized Lanes suffixes", async () => {
    await expectFixtures(["WF-U-UNRECOGNIZED-LANES-SUFFIX", "WF-A-UNRECOGNIZED-LANES-SUFFIX"], "empty");
  });

  it("rejects an appended source statement", async () => {
    await expectFixtures(["PM-U-WITH-SOURCE-SUFFIX", "PM-A-WITH-SOURCE-SUFFIX", "WF-U-WITH-SOURCE-SUFFIX", "WF-A-WITH-SOURCE-SUFFIX"], "empty");
  });

  it("rejects a graph-like 8192-byte PM probe when the complete read is SOURCE-STRING", async () => {
    const link = linkFor("/tmp/complete-pm-authority", 1);
    const encoded = new TextEncoder().encode(LONG_PM_U);
    const prefix = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(encoded.subarray(0, 8192));
    expect(new TextEncoder().encode(prefix).byteLength).toBe(8192);
    const probe = vi.fn<PluginSessionLinks["probe"]>(async () => ({ ok: true, link, text: prefix, bytes: 8193, truncated: true, mediaType: "text/plain" }));
    const read = vi.fn<PluginSessionLinks["read"]>(async () => graphArtifact(link, SOURCE_STRING));
    expect(await resolveLatestGraph(snapshotWith([link]), probe, read)).toEqual({ status: "empty" });
    expect(probe).toHaveBeenCalledExactlyOnceWith(link, { maxBytes: 8192 });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  const unicodeLaneRow = "  ├─ ◐ lane review           1/1 [██████████] 100% waiting";
  function replacePmURow(replacement: string): string {
    const changed = PM_U.replace(unicodeLaneRow, replacement);
    if (changed === PM_U) throw new Error("The exact PM-U lane row was not found");
    return changed;
  }
  const asciiLaneRow = "    +- [~] lane review           1/1 [##########] 100% waiting";
  function replacePmARow(replacement: string): string {
    const changed = PM_A.replace(asciiLaneRow, replacement);
    if (changed === PM_A) throw new Error("The exact PM-A lane row was not found");
    return changed;
  }

  it.each([
    ["Unicode opaque lane label", replacePmURow("  ├─ ◐ lane n/a           1/1 [██████████] 100% waiting")],
    ["ASCII opaque lane label", replacePmARow("    +- [~] lane n/a           1/1 [##########] 100% waiting")],
  ] as const)("accepts an opaque lane n/a label before a valid fraction in %s", async (_name, text) => {
    const result = await resolveText(text);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(text);
  });

  it.each([
    ["finite signed exponent cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor -0.25e+2`), "ready"],
    ["finite integer cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 0`), "ready"],
    ["finite decimal cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 12.5`), "ready"],
    ["zero-space label and fraction", replacePmURow("  ├─ ◐ lane compact1/1 [██████████] 100% waiting"), "ready"],
    ["bracket-looking label payload", replacePmURow("  ├─ ◐ lane [source] review1/1 [██████████] 100% waiting"), "ready"],
    ["evidence suffix preserves interior brackets", replacePmURow(`${unicodeLaneRow}  [evidence [inner] value]`), "ready"],
    ["permitted additional marker dashes", replacePmURow("  ├── ◐ lane review           1/1 [██████████] 100% waiting"), "ready"],
    ["wrong marker dash code point", replacePmURow("  ├- ◐ lane review           1/1 [██████████] 100% waiting"), "empty"],
    ["raw parenthesized group status is rejected", replacePmURow("  ├─ ◐ lane review           1/1 [██████████] 100% unknown (legacy)"), "empty"],
    ["cursor without evidence suffix", replacePmURow(`${unicodeLaneRow}  cursor 12.5`), "ready"],
    ["infinite cursor", replacePmURow(`${unicodeLaneRow}  [cursor evidence]  cursor 1e999`), "empty"],
    ["fractional group count", replacePmURow("  ├─ ◐ lane review           1.5/1 [██████████] 100% waiting"), "empty"],
    ["malformed decimal fraction token", replacePmURow("  ├─ ◐ lane review 1.5/1 [██████████] 100% waiting"), "empty"],
    ["decimal denominator fraction token", replacePmURow("  ├─ ◐ lane review 1/2.5 [██████████] 100% waiting"), "empty"],
    ["decimal denominator cannot skip to a later fraction", replacePmURow("  ├─ ◐ lane review 1/2.5 2/3 [██████████] 100% waiting"), "empty"],
    ["signed fraction token", replacePmURow("  ├─ ◐ lane review -1/2 [██████████] 100% waiting"), "empty"],
    ["signed fraction cannot skip to a later fraction", replacePmURow("  ├─ ◐ lane review -1/2 2/3 [██████████] 100% waiting"), "empty"],
    ["fraction token with empty denominator", replacePmURow("  ├─ ◐ lane review 1/ [██████████] 100% waiting"), "empty"],
    ["decimal token in fraction position", replacePmURow("  ├─ ◐ lane review 1.5 [██████████] 100% waiting"), "empty"],
    ["n/a in fraction position", replacePmURow("  ├─ ◐ lane review n/a [██████████] 33% waiting"), "empty"],
    ["malformed fraction-like label before a valid fraction", replacePmURow("  ├─ ◐ lane review 1.5 2/3 [██████████] 100% waiting"), "empty"],
    ["mixed meter families", replacePmURow("  ├─ ◐ lane review           1/1 [██##] 100% waiting"), "empty"],
    ["empty evidence suffix", replacePmURow(`${unicodeLaneRow}  []`), "empty"],
    ["empty lane label", replacePmURow("  ├─ ◐ lane 1/1 [██████████] 100% waiting"), "empty"],
  ] satisfies readonly (readonly [string, string, "ready" | "empty"])[])("parses PM group row delimiters for %s", async (_name, text, expected) => {
    expect((await resolveText(text)).status).toBe(expected);
  });

  function replaceUniquePmText(text: string, from: string, to: string): string {
    const index = text.indexOf(from);
    if (!text.includes(from) || text.includes(from, index + from.length)) throw new Error("Expected exactly one fixture replacement target");
    return text.slice(0, index) + to + text.slice(index + from.length);
  }

  const pmSddUnavailableReasonCases = [
    ["PM-SDD-U ! continuation", PM_SDD_U, "  changed during the authoritative snapshot check.", "  ! still part of the unavailable reason"],
    ["PM-SDD-U PROGRESS continuation", PM_SDD_U, "  changed during the authoritative snapshot check.", "  PROGRESS remains text in this reason"],
    ["PM-SDD-A ! continuation", PM_SDD_A, "  files changed during the authoritative snapshot check.", "  ! still part of the unavailable reason"],
    ["PM-SDD-A PROGRESS continuation", PM_SDD_A, "  files changed during the authoritative snapshot check.", "  PROGRESS remains text in this reason"],
  ] as const;
  it.each(pmSddUnavailableReasonCases)("keeps an unavailable reason continuation owned for %s", async (_name, text, reason, continuation) => {
    const changed = replaceUniquePmText(text, reason, `${reason}\n${continuation}`);
    const result = await resolveText(changed);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(changed);
  });

  const malformedCommaLists: readonly string[] = ["T-018,T-019", "T-018,  T-019", "T-018, , T-019", "T-018,", ", T-018", ""];
  const pmUnicodeInlineDependencyBlock = "  │    ○ T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018, T-018,\n         T-018";
  const pmSddTaskStateLine = "SDD task state  1 reviewed · SHORT-TASK current · 1 pending · 1 under final review";
  const pmUnknownCounterLine = "          1 active  ·  1 waiting  ·  0 pending  ·  0 failed  ·  0 unknown";

  it("accepts exact comma-space list syntax in dependency, SDD-current, and unknown-token records", async () => {
    const dependencyText = replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, "  │    ○ T-019   needs T-018, T-019");
    const currentText = replaceUniquePmText(PM_SDD_U, pmSddTaskStateLine, "SDD task state  1 reviewed · SHORT-TASK, OTHER-TASK current · 1 pending · 1 under final review");
    const unknownText = replaceUniquePmText(PM_U, pmUnknownCounterLine, `${pmUnknownCounterLine}\n          ? unrecognized status token(s): stale, legacy`);
    expect((await resolveText(dependencyText)).status).toBe("ready");
    expect((await resolveText(currentText)).status).toBe("ready");
    expect((await resolveText(unknownText)).status).toBe("ready");
  });

  it.each(malformedCommaLists)("rejects malformed dependency list %s", async (list) => {
    const text = replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, `  │    ○ T-019   needs ${list}`);
    expect((await resolveText(text)).status).toBe("empty");
  });

  it.each([
    ["Unicode four-space delimiter", "  │    ○ T-019    needs T-018"],
    ["Unicode empty clause without final space", "  │    ○ T-019   needs"],
    ["Unicode empty clause with final space", "  │    ○ T-019   needs "],
    ["Unicode whitespace-only clause", "  │    ○ T-019   needs    "],
    ["ASCII four-space delimiter", "    |    [ ] T-019    needs T-018"],
    ["ASCII empty clause without final space", "    |    [ ] T-019   needs"],
    ["ASCII empty clause with final space", "    |    [ ] T-019   needs "],
  ] as const)("rejects malformed raw inline dependency syntax for %s", async (name, row) => {
    const original = "    |    [ ] T-019   needs T-018, T-018, T-018, T-018, T-018, T-018, T-018,\n             T-018, T-018";
    const text = name.startsWith("ASCII")
      ? replaceUniquePmText(PM_A, original, row)
      : replaceUniquePmText(PM_U, pmUnicodeInlineDependencyBlock, row);
    expect(text).toContain(`${row}\n`);
    expect(await resolveText(text)).toEqual({ status: "empty" });
  });

  it.each(malformedCommaLists)("rejects malformed SDD-current list %s", async (list) => {
    const text = replaceUniquePmText(PM_SDD_U, pmSddTaskStateLine, `SDD task state  1 reviewed · ${list} current · 1 pending · 1 under final review`);
    expect((await resolveText(text)).status).toBe("empty");
  });

  it.each(malformedCommaLists)("rejects malformed unknown-token list %s", async (list) => {
    const text = replaceUniquePmText(PM_U, pmUnknownCounterLine, `${pmUnknownCounterLine}\n          ? unrecognized status token(s): ${list}`);
    expect((await resolveText(text)).status).toBe("empty");
  });

  it.each(N_OVER_N_FIXTURES)("accepts the exact n/n no-task summary in $id", async ({ text, expected }) => {
    expect(expected).toBe("ready");
    expect((await resolveText(text)).status).toBe("ready");
  });
  it.each(ZERO_OVER_ZERO_FIXTURES)("rejects numeric zero-over-zero in the no-task position for $id", async ({ text, expected }) => {
    expect(expected).toBe("empty");
    expect((await resolveText(text)).status).toBe("empty");
  });
  it.each(UNKNOWN_STATUS_FIXTURES)("accepts an immediately owned unknown-status continuation in $id", async ({ text, expected }) => {
    expect(expected).toBe("ready");
    expect((await resolveText(text)).status).toBe("ready");
  });
  it.each(UNKNOWN_STATUS_NEGATIVE_FIXTURES)("rejects a wrongly indented or orphaned unknown-status continuation in $id", async ({ text, expected }) => {
    expect(expected).toBe("empty");
    expect((await resolveText(text)).status).toBe("empty");
  });
  it.each(PM_SDD_FIXTURES)("accepts complete live records, wrapped hashes, and unavailable reasons in $id", async ({ text, expected }) => {
    expect(expected).toBe("ready");
    expect((await resolveText(text)).status).toBe("ready");
  });
  it.each([["PM-SDD-U", PM_SDD_U], ["PM-SDD-A", PM_SDD_A]] as const)("keeps the SDD annotation separate from subsequent PM group rows in %s", async (_id, text) => {
    const result = await resolveText(text);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(text);
  });
  it.each([
    ["short wrapped hash", PM_SDD_U.replace(`  ${"2".repeat(64)}`, `  ${"2".repeat(63)}`)],
    ["three-space hash continuation", PM_SDD_U.replace(`\n  ${"2".repeat(64)}`, `\n   ${"2".repeat(64)}`)],
    ["three-space unavailable-reason continuation", PM_SDD_U.replace("\n  changed during the authoritative snapshot check.", "\n   changed during the authoritative snapshot check.")],
  ] as const)("rejects malformed live-record ownership for %s", async (_name, text) => {
    expect((await resolveText(text)).status).toBe("empty");
  });

  interface PmSddContinuationCase { readonly name: string; readonly text: string; readonly expected: "ready" | "empty" }
  const pmSddContinuationCases: PmSddContinuationCase[] = PM_SDD_FIXTURES.flatMap(({ id, text }): PmSddContinuationCase[] => {
    const charset = id === "PM-SDD-U" ? "unicode" : "ascii";
    const separator = charset === "unicode" ? " · " : " | ";
    const dash = charset === "unicode" ? " — " : " - ";
    const annotation = text.split("\n").find((line) => line.startsWith("SDD task state  "));
    const group = text.split("\n").find((line) => line.includes("lane review-lane 0/3"));
    const reason = charset === "unicode" ? "  changed during the authoritative snapshot check." : "  files changed during the authoritative snapshot check.";
    const liveHeader = `LIVE SDD lane review-lane${dash}ACCEPTED PM EVIDENCE`;
    const revisionRecord = `SDD revision 27${dash}FINAL_REVIEW_PENDING`;
    if (annotation === undefined || group === undefined || !text.includes(reason)) throw new Error(`Missing complete ${id} ownership fixture`);
    const replaceExact = (from: string, to: string): string => replaceUniquePmText(text, from, to);
    const hash = "2".repeat(64);
    const wrappedAnnotation = `SDD task state  1 reviewed${separator.slice(0, -1)}\n  SHORT-TASK current${separator.slice(0, -1)}\n  1 pending${separator}1 under\n  final review`;
    const wrappedHeader = `LIVE SDD lane\n  review-lane${dash}ACCEPTED PM EVIDENCE`;
    const wrappedRevision = `SDD revision 27${dash.trimEnd()}\n  FINAL_REVIEW_PENDING`;
    const staleRecord = `LIVE SDD STALE${dash}lane stale-lane\n  state changed during revalidation\nLIVE SDD SNAPSHOT SHA-256`;
    return [
      { name: `${id} wrapped task-state fields and separators`, text: replaceExact(annotation, wrappedAnnotation), expected: "ready" },
      { name: `${id} wrapped available evidence literal`, text: replaceExact("ACCEPTED PM EVIDENCE", "ACCEPTED PM\n  EVIDENCE"), expected: "ready" },
      { name: `${id} wrapped LIVE SDD lane header`, text: replaceExact(liveHeader, wrappedHeader), expected: "ready" },
      { name: `${id} wrapped SDD revision phase`, text: replaceExact(revisionRecord, wrappedRevision), expected: "ready" },
      { name: `${id} unavailable reason keeps owned continuation text`, text: replaceExact(reason, `${reason}\n  while the second pinned file was being checked.`), expected: "ready" },
      { name: `${id} unavailable reason stops before the next reserved record`, text: replaceExact("LIVE SDD SNAPSHOT SHA-256", staleRecord), expected: "ready" },
      { name: `${id} orphan two-space LIVE SDD header continuation`, text: replaceExact(liveHeader, `  review-lane${dash}ACCEPTED PM EVIDENCE\n${liveHeader}`), expected: "empty" },
      { name: `${id} orphan task-state continuation after group row`, text: replaceExact(group, `${group}\n  1 pending`), expected: "empty" },
      { name: `${id} group row interrupts required hash continuation`, text: replaceExact(`Progress SHA-256\n  ${hash}`, `Progress SHA-256\n${group}\n  ${hash}`), expected: "empty" },
      { name: `${id} group row interrupts unavailable reason`, text: replaceExact(reason, group), expected: "empty" },
      { name: `${id} malformed group cannot continue task-state annotation`, text: replaceExact(group, group.replace("0/3", "n/a")), expected: "empty" },
      { name: `${id} unrelated two-space annotation payload`, text: replaceExact(annotation, `${annotation}\n  arbitrary unrelated payload`), expected: "empty" },
      { name: `${id} three-space task-state continuation`, text: replaceExact(annotation, wrappedAnnotation.replace("\n  SHORT-TASK", "\n   SHORT-TASK")), expected: "empty" },
      { name: `${id} hash-shaped orphan after snapshot`, text: replaceExact("514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf", `514bd8c79dd506858244ddbb2294ef7fe3c114bc80cd2d0ac1fa8c5402c29ecf\n  ${hash}`), expected: "empty" },
      { name: `${id} complete-artifact source suffix`, text: `${text}print("progress")\n`, expected: "empty" },
    ];
  });
  it.each(pmSddContinuationCases)("enforces continuation ownership for $name", async ({ text, expected }) => {
    const result = await resolveText(text);
    expect(result.status).toBe(expected);
    if (expected === "ready") expect(result.text).toBe(text);
    else expect(result).toEqual({ status: "empty" });
  });

  const pmSddBoundaryCases: PmSddContinuationCase[] = PM_SDD_FIXTURES.flatMap(({ id, text }): PmSddContinuationCase[] => {
    const dash = id === "PM-SDD-U" ? " — " : " - ";
    const header = `LIVE SDD lane review-lane${dash}ACCEPTED PM EVIDENCE`;
    const task = `TASK-REVIEW-ALPHA reviewed${dash}not integrated`;
    const reason = id === "PM-SDD-U"
      ? "  changed during the authoritative snapshot check."
      : "  files changed during the authoritative snapshot check.";
    const replaceExact = (from: string, to: string): string => replaceUniquePmText(text, from, to);
    const malformedReservedPrefixes = [
      "State SHA-256x", "Progress SHA-256x", "Previous state SHA-256x", "Typed event SHA-256x",
      "SDD revision27", "SDD runx", "SDD task statex", "LIVE SDDx",
    ];
    return [
      ...["ACCEPTED PM EVIDENCE", "LIVE / UNCAPTURED"].flatMap((capture): PmSddContinuationCase[] => [
        { name: `${id} T3-F1 unwrapped opaque lane with ${capture}`, text: replaceExact(header, `LIVE SDD lane phase${dash}review lane${dash}${capture}`), expected: "ready" },
        { name: `${id} T3-F1 wrapped opaque lane with ${capture}`, text: replaceExact(header, `LIVE SDD lane phase${dash}review\n  lane${dash}${capture}`), expected: "ready" },
      ]),
      ...[
        `LIVE SDD lane phase${dash}review\n  lane${dash}INVALID`,
        `LIVE SDD lane phase${dash}review\n  lane${dash}ACCEPTED PM`,
        `LIVE SDD lane phase${dash}review\n  lane${dash}ACCEPTED PM EVIDENCE extra`,
        "LIVE SDD lane phase\n  review lane ACCEPTED PM EVIDENCE",
        `LIVE SDD lane${dash}ACCEPTED PM EVIDENCE`,
      ].map<PmSddContinuationCase>((invalidHeader) => ({
        name: `${id} T3-F1 rejects invalid completed header ${invalidHeader}`,
        text: replaceExact(header, invalidHeader), expected: "empty",
      })),
      ...malformedReservedPrefixes.map<PmSddContinuationCase>((prefix) => ({
        name: `${id} T3-F2 rejects reserved prefix ${prefix} as a pending task`,
        text: replaceExact(task, `${prefix} pending`), expected: "empty",
      })),
      ...malformedReservedPrefixes.map<PmSddContinuationCase>((prefix) => ({
        name: `${id} T3-F2 preserves ${prefix} inside selected task detail`,
        text: replaceExact(task, `TASK-REVIEW-ALPHA current${dash}${prefix} pending`), expected: "ready",
      })),
      { name: `${id} T3-F2 rejects malformed delimited hash`, text: replaceExact(task, "Progress SHA-256 xyz pending"), expected: "empty" },
      ...["  ✓ Design done", "  [x] Design done", "  ───", "  ---", "  ✓ Design invalid", "  [x] Design invalid"].map<PmSddContinuationCase>((line) => ({
        name: `${id} T3-F3 rejects structural reason continuation ${line}`,
        text: replaceExact(reason, line), expected: "empty",
      })),
      { name: `${id} T3-F3 keeps ordinary reason continuation`, text, expected: "ready" },
      { name: `${id} T3-F3 keeps structural-looking text inside reason prose`, text: replaceExact(reason, "  the ✓ Design done text and --- rule were recorded during revalidation."), expected: "ready" },
    ];
  });
  it.each(pmSddBoundaryCases)("enforces live SDD boundary regression $name", async ({ name, text, expected }) => {
    const link = linkFor(`/tmp/live-boundary-${name}`, 1);
    const probe: PluginSessionLinks["probe"] = async () => graphProbe(link, text);
    const read: PluginSessionLinks["read"] = async () => graphArtifact(link, text, createHash("sha256").update(text).digest("hex"));
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const cached = createCachedGraphResolver({ cache, isCurrent: () => true });
    for (const resolve of [resolveLatestGraph, cached, cached]) {
      const result = await resolve(snapshotWith([link]), probe, read);
      expect(result.status).toBe(expected);
      if (expected === "ready") {
        expect(result.text).toBe(text);
        expect(result.artifact?.text).toBe(text);
      } else expect(result).toEqual({ status: "empty" });
    }
    expect(cache.size).toBe(1);
  });

  it.each(ALL_GRAPH_FIXTURES)("classifies uncached, cold-cache, and warm-cache complete fixture $id", async ({ id, text, expected }) => {
    expect(createHash("sha256").update(text).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
    const link = linkFor(`/tmp/matrix-${id}`, 1);
    const probe: PluginSessionLinks["probe"] = async () => graphProbe(link, text);
    const read: PluginSessionLinks["read"] = async () => graphArtifact(link, text);
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const cached = createCachedGraphResolver({ cache, isCurrent: () => true });
    for (const resolve of [resolveLatestGraph, cached, cached]) {
      const result = await resolve(snapshotWith([link]), probe, read);
      expect(result.status).toBe(expected);
      if (expected === "ready") {
        expect(result.text).toBe(text);
        expect(result.artifact?.text).toBe(text);
      } else expect(result).toEqual({ status: "empty" });
    }
    expect(cache.size).toBe(1);
  });

  it.each([["LONG-PM-U", LONG_PM_U], ["LONG-PM-A", LONG_PM_A]] as const)("classifies the complete read beyond the exact 8192-byte prefix for %s", async (id, text) => {
    const encoded = new TextEncoder().encode(text);
    const prefixBytes = encoded.subarray(0, 8192);
    const prefix = id === "LONG-PM-U"
      ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(prefixBytes)
      : new TextDecoder("utf-8", { fatal: true }).decode(prefixBytes);
    expect(new TextEncoder().encode(prefix).byteLength).toBe(8192);
    if (id === "LONG-PM-A") expect(prefix).toBe(LONG_PM_A.slice(0, 8192));
    else {
      expect(encoded.byteLength).toBe(14306);
      expect(new TextEncoder().encode(PM_U).byteLength).toBe(1906);
    }
    expect(encoded.byteLength).toBeGreaterThan(8192);
    const link = linkFor(`/tmp/${id}`, 1);
    const probe = vi.fn<PluginSessionLinks["probe"]>(async () => ({ ok: true, link, text: prefix, bytes: 8193, truncated: true, mediaType: "text/plain" }));
    const read = vi.fn<PluginSessionLinks["read"]>(async () => graphArtifact(link, text));
    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(text);
    expect(probe).toHaveBeenCalledExactlyOnceWith(link, { maxBytes: 8192 });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it.each([
    ["status-shaped bracket payload in a group label", replacePmURow("  ├─ ◐ lane review running  [payload] phase1/1 [██████████] 100% waiting  [evidence]"), "ready"],
    ["Unicode line separator in metadata", PM_U.replace("pm-run-demo", "pm-run-\u2028demo"), "ready"],
    ["Unicode paragraph separator in a group label", replacePmURow("  ├─ ◐ lane review\u2029split1/1 [██████████] 100% waiting"), "ready"],
    ["Unicode line separator in evidence", replacePmURow(`${unicodeLaneRow}  [evidence\u2028value]`), "ready"],
    ["Unicode line separator in a raw milestone status", "PM WORKFLOW\n ? Design unknown (legacy\u2028status)\n  │\n ● Spec running\n  │\n", "ready"],
    ["Unicode paragraph separator in SDD current IDs", PM_SDD_U.replace("SHORT-TASK current", "SHORT\u2029TASK current"), "ready"],
    ["Unicode line separator in an owned reason continuation", PM_SDD_U.replace("  changed during", "  changed\u2028again during"), "ready"],
    ["mixed header field separators", PM_U.replace("epoch 1  ·  phase", "epoch 1  |  phase"), "empty"],
    ["mixed SDD field separators", PM_SDD_U.replace("1 reviewed · SHORT-TASK", "1 reviewed | SHORT-TASK"), "empty"],
    ["malformed group prefix in an unavailable reason", PM_SDD_U.replace("  changed during the authoritative snapshot check.", "  ├- ◐ lane fake1/1 [██] 100% running"), "empty"],
    ["malformed reviewed detail ending in pending", PM_SDD_U.replace("TASK-REVIEW-ALPHA reviewed — not integrated", "TASK-REVIEW-ALPHA reviewed — nonsense pending"), "empty"],
    ["rightmost valid live task boundary", PM_SDD_U.replace("TASK-REVIEW-ALPHA reviewed — not integrated", "TASK current — detail reviewed — integrated"), "ready"],
    ["raw dependency spacing after a Unicode line separator", PM_U.replace(pmUnicodeInlineDependencyBlock, "  │    ○ T-\u2028019    needs T-018"), "empty"],
  ] satisfies readonly (readonly [string, string, "ready" | "empty"])[])("enforces PM payload boundaries for %s", async (_name, text, expected) => {
    const result = await resolveText(text);
    expect(result.status).toBe(expected);
    if (expected === "ready") expect(result.text).toBe(text);
    else expect(result).toEqual({ status: "empty" });
  });

  it("accepts a complete BUILD-U read after an ordinary PIPES probe", async () => {
    const link = linkFor("/tmp/ordinary-prefix", 1);
    const result = await resolveLatestGraph(snapshotWith([link]), async () => graphProbe(link, PIPES), async () => graphArtifact(link, BUILD_U));
    expect(result.status).toBe("ready");
    expect(result.text).toBe(BUILD_U);
  });
});

describe("resolveLatestGraph", () => {
  it("reuses classification for fresh matching bytes and bypasses or retires cache writes", async () => {
    const candidate = linkFor("/tmp/cache-test.txt", 1);
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    let digest = "a".repeat(64);
    let current = true;
    const read = vi.fn(async (item: PluginSessionLink) => graphArtifact(item, nonPmGraphText, digest));
    const options = { cache, isCurrent: () => current };
    const resolve = createCachedGraphResolver(options);
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    expect(cache.size).toBe(1);
    const stored = [...cache.values()][0];
    const storedKey = [...cache.keys()][0];
    if (stored === undefined || storedKey === undefined) throw new Error("missing cache entry");
    cache.set(storedKey, { text: stored.text, ready: false });
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
    const bypass = createCachedGraphResolver({ ...options, bypassCache: true });
    expect((await bypass(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    digest = "b".repeat(64);
    expect((await resolve(snapshotWith([candidate]), probeText, read)).status).toBe("ready");
    expect(cache.size).toBe(2);
    digest = "c".repeat(64);
    current = false;
    await resolve(snapshotWith([candidate]), probeText, read);
    expect(cache.size).toBe(2);
  });

  it("reclassifies complete text when the exact metadata key is reused", async () => {
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const resolve = createCachedGraphResolver({ cache, isCurrent: () => true });
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => graphProbe(candidate, BUILD_U));
    const read = vi.fn<PluginSessionLinks["read"]>()
      .mockResolvedValueOnce(sameKeyArtifact(BUILD_U))
      .mockResolvedValueOnce(sameKeyArtifact(SOURCE_STRING));

    expect((await resolve(snapshotWith([sameCacheLink]), probe, read)).status).toBe("ready");
    expect((await resolve(snapshotWith([sameCacheLink]), probe, read)).status).toBe("empty");
    expect([...cache.values()]).toEqual([{ text: SOURCE_STRING, ready: false }]);
  });

  it("evicts the oldest key through 401 real resolver insertions", async () => {
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const resolve = createCachedGraphResolver({ cache, isCurrent: () => true });
    for (let index = 0; index < 401; index += 1) {
      const candidate = linkFor(`/tmp/graph-cache-entry-${String(index)}.txt`, index + 1);
      const probe: PluginSessionLinks["probe"] = async (link) => graphProbe(link, PIPES);
      const read: PluginSessionLinks["read"] = async (link) => ({
        ok: true,
        link,
        text: PIPES,
        size: new TextEncoder().encode(PIPES).byteLength,
        sha256: String(index).padStart(64, "0"),
        fetchedAt: "now",
      });
      expect((await resolve(snapshotWith([candidate]), probe, read)).status).toBe("empty");
    }
    expect(cache.size).toBe(400);
    expect([...cache.keys()].some((key) => key.includes("/tmp/graph-cache-entry-0.txt"))).toBe(false);
  });

  it("probes newest-first and keeps graphless candidates ordinary", async () => {
    const newest = linkFor("/tmp/newest", 30);
    const older = linkFor("/tmp/older", 20);
    const original = snapshotWith([older, newest]);
    const order: string[] = [];
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (link, options) => {
      order.push(link.target);
      expect(options).toEqual({ maxBytes: 8192 });
      return graphProbe(link, link === newest ? PIPES : BUILD_U);
    });
    const read = vi.fn<PluginSessionLinks["read"]>(async (link) => graphArtifact(link, link === newest ? PIPES : BUILD_U));

    const result = await resolveLatestGraph(original, probe, read);

    expect(order).toEqual([newest.target, older.target]);
    expect(result.status).toBe("ready");
    expect(result.link?.target).toBe(older.target);
    expect(original.links.map(({ target }) => target)).toEqual([older.target, newest.target]);
    expect(result.newerUnreadable).toBeUndefined();
  });

  it("orders candidates by message, part, and match without mutating the snapshot", async () => {
    const links = [
      linkFor("/tmp/lower-message", 2),
      { ...linkFor("/tmp/lower-part", 3), lastOrdinal: { message: 5, part: 1, match: 99 } },
      { ...linkFor("/tmp/lower-match", 4), lastOrdinal: { message: 5, part: 2, match: 1 } },
      { ...linkFor("/tmp/highest-match", 5), lastOrdinal: { message: 5, part: 2, match: 2 } },
    ];
    const source = snapshotWith(links);
    const originalLinks = [...source.links];
    const probed: string[] = [];
    const probe: PluginSessionLinks["probe"] = async (candidate) => {
      probed.push(candidate.target);
      return errorProbe(candidate, "unsupported");
    };

    const result = await resolveLatestGraph(source, probe, async (candidate) => graphArtifact(candidate, BUILD_U));

    expect(result.status).toBe("error");
    expect(probed).toEqual([
      "/tmp/highest-match",
      "/tmp/lower-match",
      "/tmp/lower-part",
      "/tmp/lower-message",
    ]);
    expect(source.links).toEqual(originalLinks);
    expect(source.links).toBe(links);
  });

  it("keeps graphless candidates from creating newer-unreadable metadata", async () => {
    const newest = linkFor("/tmp/newest-failed", 3);
    const graphless = linkFor("/tmp/graphless", 2);
    const older = linkFor("/tmp/older-failed", 1);
    const result = await resolveLatestGraph(
      snapshotWith([older, graphless, newest]),
      async (candidate) => candidate === graphless ? graphProbe(candidate, PIPES) : errorProbe(candidate, "denied"),
      async (candidate) => graphArtifact(candidate, PIPES),
    );

    expect(result).toMatchObject({ status: "error", error: { code: "denied" } });
    expect(result.title).toBeUndefined();
    expect(result.newerUnreadable).toBeUndefined();
  });

  it("lets exhausted probe budget outrank accumulated probe failures", async () => {
    const candidates = Array.from({ length: 25 }, (_, index) => linkFor(`/tmp/probe-failure-${String(index)}`, 100 - index));
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => errorProbe(candidate, "denied"));

    const result = await resolveLatestGraph(snapshotWith(candidates), probe, async (candidate) => graphArtifact(candidate, BUILD_U));

    expect(result).toEqual({ status: "incomplete", incompleteReason: "probe-budget" });
    expect(probe).toHaveBeenCalledTimes(24);
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it("lets exhausted read budget outrank accumulated probe failures", async () => {
    const candidates = Array.from({ length: 9 }, (_, index) => linkFor(`/tmp/read-failure-${String(index)}`, 100 - index));
    const failedProbe = candidates[0];
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (candidate) => candidate === failedProbe
      ? errorProbe(candidate, "denied")
      : graphProbe(candidate, PIPES));
    const read = vi.fn<PluginSessionLinks["read"]>(async (candidate) => graphArtifact(candidate, SOURCE_STRING));

    const result = await resolveLatestGraph(snapshotWith(candidates), probe, read);

    expect(result).toEqual({ status: "incomplete", incompleteReason: "read-budget" });
    expect(probe).toHaveBeenCalledTimes(9);
    expect(read).toHaveBeenCalledTimes(8);
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it("arbitrates a newer probe failure and makes full-read failure terminal", async () => {
    const newest = linkFor("/tmp/newest", 2);
    const older = linkFor("/tmp/older", 1);
    const oldest = linkFor("/tmp/oldest", 0);
    const probe = vi.fn<PluginSessionLinks["probe"]>()
      .mockResolvedValueOnce(errorProbe(newest, "denied"))
      .mockResolvedValueOnce(graphProbe(older, BUILD_U));
    const read = vi.fn<PluginSessionLinks["read"]>().mockResolvedValueOnce(errorRead(older, "malformed"));

    const result = await resolveLatestGraph(snapshotWith([newest, older, oldest]), probe, read);

    expect(result.status).toBe("error");
    expect(result.error?.code).toBe("malformed");
    expect(probe).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalledWith(newest);
    expect(read).not.toHaveBeenCalledWith(oldest);
  });

  it("bypasses a fixed-key cache entry without reading or writing it", async () => {
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>([
      [sameCacheKey(), { text: SOURCE_STRING, ready: false }],
    ]);
    const before = JSON.stringify([...cache.entries()]);
    const get = vi.spyOn(cache, "get");
    const set = vi.spyOn(cache, "set");
    const remove = vi.spyOn(cache, "delete");
    const resolve = createCachedGraphResolver({ cache, isCurrent: () => true, bypassCache: true });
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (link, options) => {
      expect(options).toEqual({ maxBytes: 8192, bypassCache: true });
      return graphProbe(link, BUILD_U);
    });
    const read = vi.fn<PluginSessionLinks["read"]>(async (link, options) => {
      expect(options).toEqual({ bypassCache: true });
      return sameKeyArtifact(BUILD_U);
    });

    expect((await resolve(snapshotWith([sameCacheLink]), probe, read)).status).toBe("ready");
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(JSON.stringify([...cache.entries()])).toBe(before);
  });

  it("keeps direct resolver calls uncached when classification options are omitted", async () => {
    const probe: PluginSessionLinks["probe"] = async (candidate) => graphProbe(candidate, BUILD_U);
    const read = vi.fn<PluginSessionLinks["read"]>()
      .mockResolvedValueOnce(sameKeyArtifact(BUILD_U))
      .mockResolvedValueOnce(sameKeyArtifact(SOURCE_STRING));
    const snapshot = snapshotWith([sameCacheLink]);

    expect((await resolveLatestGraph(snapshot, probe, read)).status).toBe("ready");
    expect((await resolveLatestGraph(snapshot, probe, read)).status).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("leaves an existing cache unchanged after a stale resolver completion", async () => {
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>([
      [sameCacheKey(), { text: BUILD_U, ready: true }],
    ]);
    const resolve = createCachedGraphResolver({ cache, isCurrent: () => false });
    const before = JSON.stringify([...cache.entries()]);

    expect((await resolve(
      snapshotWith([sameCacheLink]),
      async (candidate) => graphProbe(candidate, BUILD_U),
      async () => sameKeyArtifact(SOURCE_STRING),
    )).status).toBe("empty");
    expect(JSON.stringify([...cache.entries()])).toBe(before);
  });

  it.each(ALL_GRAPH_FIXTURES)("keeps literal uncached, warm-cache, replacement, and bypass outcomes for $id", async ({ text, expected }) => {
    const probe: PluginSessionLinks["probe"] = async (candidate) => graphProbe(candidate, BUILD_U);
    const source = snapshotWith([sameCacheLink]);
    const readFixture: PluginSessionLinks["read"] = async () => sameKeyArtifact(text);
    const uncached = await resolveLatestGraph(source, probe, readFixture);
    expect(uncached.status).toBe(expected);
    if (expected === "ready") expect(uncached.text).toBe(text);

    const coldCache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const coldResolve = createCachedGraphResolver({ cache: coldCache, isCurrent: () => true });
    const cold = await coldResolve(source, probe, readFixture);
    const warm = await coldResolve(source, probe, readFixture);
    for (const result of [cold, warm]) {
      expect(result.status).toBe(expected);
      if (expected === "ready") expect(result.text).toBe(text);
    }
    expect(coldCache.get(sameCacheKey())).toEqual({ text, ready: expected === "ready" });

    const replacementCache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const replacementResolve = createCachedGraphResolver({ cache: replacementCache, isCurrent: () => true });
    const readBuild: PluginSessionLinks["read"] = async () => sameKeyArtifact(BUILD_U);
    expect((await replacementResolve(source, probe, readBuild)).status).toBe("ready");
    expect((await replacementResolve(source, probe, readFixture)).status).toBe(expected);
    expect(replacementCache.get(sameCacheKey())).toEqual({ text, ready: expected === "ready" });

    const bypassCache = new Map<string, { readonly text: string; readonly ready: boolean }>([
      [sameCacheKey(), { text: BUILD_U, ready: true }],
    ]);
    const before = JSON.stringify([...bypassCache.entries()]);
    const get = vi.spyOn(bypassCache, "get");
    const set = vi.spyOn(bypassCache, "set");
    const deleteEntry = vi.spyOn(bypassCache, "delete");
    const bypassResolve = createCachedGraphResolver({ cache: bypassCache, isCurrent: () => true, bypassCache: true });
    const bypassResult = await bypassResolve(source, probe, readFixture);
    expect(bypassResult.status).toBe(expected);
    if (expected === "ready") expect(bypassResult.text).toBe(text);
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(deleteEntry).not.toHaveBeenCalled();
    expect(JSON.stringify([...bypassCache.entries()])).toBe(before);
  });

  it("preserves all ready-result metadata across uncached, cold, warm, and bypass resolution", async () => {
    const selected: PluginSessionLink = {
      ...linkFor("/tmp/ready-metadata-preservation", 1),
      verification: { digest: "a".repeat(64), ordinal: { message: 1, part: 0, match: 0 } },
    };
    const newest = linkFor("/tmp/newest-unreadable-metadata", 3);
    const otherUnreadable = linkFor("/tmp/other-unreadable-metadata", 2);
    const text = `\uFEFF${BUILD_U}`;
    const artifact = { ...graphArtifact(selected, text, "a".repeat(64)), modifiedAt: SAME_CACHE_METADATA.modifiedAt };
    const source = snapshotWith([selected, otherUnreadable, newest]);
    const probe: PluginSessionLinks["probe"] = async (candidate) => candidate === selected
      ? graphProbe(candidate, BUILD_U)
      : errorProbe(candidate, candidate === newest ? "denied" : "unavailable");
    const read: PluginSessionLinks["read"] = async () => artifact;
    const expected: GraphResolution = {
      status: "ready",
      link: selected,
      text,
      artifact,
      verified: true,
      title: "latest readable graph",
      newerUnreadable: { target: newest.target, code: "denied" },
    };

    const uncached = await resolveLatestGraph(source, probe, read);
    const cache = new Map<string, { readonly text: string; readonly ready: boolean }>();
    const cachedResolve = createCachedGraphResolver({ cache, isCurrent: () => true });
    const cold = await cachedResolve(source, probe, read);
    const warm = await cachedResolve(source, probe, read);
    const bypass = await createCachedGraphResolver({ cache, isCurrent: () => true, bypassCache: true })(source, probe, read);
    for (const result of [uncached, cold, warm, bypass]) {
      expect(result).toStrictEqual(expected);
      expect(result.link).toBe(selected);
      expect(result.artifact).toBe(artifact);
      expect(result.text).toBe(text);
    }
  });

  it("reports digest verification from complete bytes without using labels or MIME", async () => {
    const candidate = {
      ...linkFor(`/tmp/graph-${"a".repeat(64)}-${"a".repeat(64)}.txt`, 1),
      label: "Build progress",
      verification: { digest: "a".repeat(64), fingerprint: "a".repeat(64), ordinal: { message: 1, part: 0, match: 0 } },
    };
    const result = await resolveLatestGraph(
      snapshotWith([candidate]),
      async (link) => ({ ...graphProbe(link, BUILD_U), mediaType: "text/plain" }),
      async (link) => ({ ...graphArtifact(link, BUILD_U, "a".repeat(64)), mediaType: "text/plain" }),
    );

    expect(result.status).toBe("ready");
    expect(result.verified).toBe(true);
  });

  it("does not classify a filename, label, MIME type, or verification token", async () => {
    const link = {
      ...linkFor("/tmp/progress-12.txt", 1),
      label: "Build progress",
      verification: { digest: "a".repeat(64), ordinal: { message: 1, part: 0, match: 0 } },
    };
    const result = await resolveLatestGraph(
      snapshotWith([link]),
      async (candidate) => ({ ...graphProbe(candidate, PIPES), mediaType: "text/plain" }),
      async (candidate) => ({ ...graphArtifact(candidate, PIPES), mediaType: "text/plain" }),
    );

    expect(result).toEqual({ status: "empty" });
  });

  it("publishes a graph on the final permitted full read", async () => {
    const links = Array.from({ length: 8 }, (_, index) => linkFor(`/tmp/final-cache-${String(index)}`, 100 - index));
    const final = links.at(-1);
    if (final === undefined) throw new Error("Expected final candidate");
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (link) => graphProbe(link, BUILD_U, true));
    const read = vi.fn<PluginSessionLinks["read"]>(async (link) => graphArtifact(link, link === final ? BUILD_U : SOURCE_STRING));

    const result = await resolveLatestGraph(snapshotWith(links), probe, read);

    expect(result).toMatchObject({ status: "ready", link: final, text: BUILD_U });
  });

  it("returns incomplete without selecting a graph when the read budget wins", async () => {
    const links = Array.from({ length: 10 }, (_, index) => linkFor(`/tmp/budget-${String(index)}`, 100 - index));
    const probe = vi.fn<PluginSessionLinks["probe"]>(async (link) => graphProbe(link, PIPES, true));
    const read = vi.fn<PluginSessionLinks["read"]>(async (link) => graphArtifact(link, SOURCE_STRING));

    const result = await resolveLatestGraph(snapshotWith(links), probe, read);

    expect(result).toEqual({ status: "incomplete", incompleteReason: "read-budget" });
    expect(read).toHaveBeenCalledTimes(8);
  });
  it("classifies extensionless URLs by content, not labels or filenames", async () => {
    const extensionlessUrl = linkFor("https://graphs.example.test/latest", 3, "url");
    await expect(resolveLatestGraph(
      snapshotWith([extensionlessUrl]),
      async (link) => graphProbe(link, nonPmGraphText),
      async (link) => graphArtifact(link, nonPmGraphText),
    )).resolves.toMatchObject({ status: "ready", link: extensionlessUrl });

    const misleading = { ...linkFor("/tmp/progress-12.txt", 4), label: "Latest graph progress" };
    await expect(resolveLatestGraph(
      snapshotWith([misleading]),
      async (link) => graphProbe(link, graphlessPmNamedText),
      async (link) => graphArtifact(link, graphlessPmNamedText),
    )).resolves.toMatchObject({ status: "empty" });
  });

  it("reports incomplete read-budget instead of claiming the latest graph", async () => {
    const newer = Array.from({ length: 13 }, (_, index) => linkFor(`/tmp/large-newer-${String(index)}.txt`, 30 - index));
    const largeNonGraphText = "ordinary prose ".repeat(700);
    expect(new TextEncoder().encode(largeNonGraphText).byteLength).toBeGreaterThan(8_192);
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, largeNonGraphText.slice(0, 8_192), true));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, largeNonGraphText));

    const result = await resolveLatestGraph(snapshotWith(newer), probe, read);

    expect(probe.mock.calls.length).toBeLessThanOrEqual(24);
    expect(read).toHaveBeenCalledTimes(8);
    expect(read.mock.calls.length).toBeLessThanOrEqual(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it("finds an older graph after newer non-graph links", async () => {
    const newer = newerNonGraphLinks.slice(0, 7);
    const probe = vi.fn(async (link: PluginSessionLink) => link === pmFullRenderLink
      ? graphProbe(link, BUILD_U, true)
      : graphProbe(link, "ordinary prose", false));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([...newer, pmFullRenderLink]), probe, read);

    expect(result.status).toBe("ready");
    expect(result.link).toBe(pmFullRenderLink);
    expect(result.title).toBe("latest graph");
    expect(probe).toHaveBeenCalledTimes(8);
    expect(probe.mock.calls.length).toBeLessThanOrEqual(24);
    expect(read).toHaveBeenCalledTimes(8);
    expect(read).toHaveBeenLastCalledWith(pmFullRenderLink);
  });

  it("falls back to an older graph after more than twelve newer probe failures", async () => {
    const probe = vi.fn(async (link: PluginSessionLink) => link === pmFullRenderLink
      ? graphProbe(link, BUILD_U)
      : errorProbe(link, "unsupported"));
    const result = await resolveLatestGraph(snapshotWith([...newerNonGraphLinks, pmFullRenderLink]), probe, readGraph);
    expect(result.status).toBe("ready");
    expect(result.link).toBe(pmFullRenderLink);
    expect(result.title).toBe("latest readable graph");
    expect(probe).toHaveBeenCalledTimes(14);
  });

  it("accepts extensionless and non-PM graph content", async () => {
    expect((await resolveLatestGraph(snapshotFor(extensionlessGraphTarget), probeText, readGraph)).status).toBe("ready");
    const nonPm = linkFor("/tmp/non-pm-graph", 2);
    const result = await resolveLatestGraph(snapshotWith([nonPm]), async (link) => graphProbe(link, BUILD_A), async (link) => graphArtifact(link, BUILD_A));
    expect(result.status).toBe("ready");
    expect(result.link).toBe(nonPm);
  });

  it("handles repeated citations and every supported target shape", async () => {
    const targets: { target: string; kind: "file" | "url" }[] = [
      { target: extensionlessGraphTarget, kind: "file" },
      { target: urlGraphTarget, kind: "url" },
      { target: "file://localhost/tmp/a.txt", kind: "file" },
      { target: "file:///tmp/a%20b.txt", kind: "file" },
      { target: "file:///tmp/a%2520b.txt", kind: "file" },
    ];
    for (const entry of targets) {
      const candidate = linkFor(entry.target, 2, entry.kind);
      const read = vi.fn(async (link: PluginSessionLink) => {
        if (link.target === "file:///tmp/a%2520b.txt") {
          expect(decodeURIComponent(new URL(link.target).pathname)).toBe("/tmp/a%20b.txt");
        }
        return graphArtifact(link, nonPmGraphText);
      });
      await expect(resolveLatestGraph(snapshotWith([candidate]), probeText, read)).resolves.toMatchObject({ status: "ready", link: candidate });
    }

    const repeated = { ...pmFullRenderLink, occurrences: 3 };
    await expect(resolveLatestGraph(snapshotWith([repeated]), probeText, readGraph)).resolves.toMatchObject({ status: "ready", link: repeated });

    const denied = linkFor("/outside/denied.txt", 2);
    const deniedResult = await resolveLatestGraph(snapshotWith([denied]), async (link) => errorProbe(link, "denied"), readGraph);
    expect(deniedResult).toMatchObject({ status: "error", error: { code: "denied" } });
  });

  it("full-reads a complete graphless probe before classifying the artifact", async () => {
    const link = linkFor("/tmp/ordinary-prose.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", false));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, nonPmGraphText));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "ready", link, text: nonPmGraphText, artifact: { sha256: "a".repeat(64) } });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("full-reads a truncated graphless probe before classifying the artifact", async () => {
    const link = linkFor("/tmp/large-ordinary-prose.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toEqual({ status: "empty" });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("full-reads a truncated graphless prefix when later bytes carry graph signals", async () => {
    const link = linkFor("/tmp/graph-after-prefix.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, "ordinary prose", true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, nonPmGraphText));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "ready", link, text: nonPmGraphText });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("treats a complete graph probe's full-read failure as terminal", async () => {
    const link = linkFor("/tmp/complete-graph.txt", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, nonPmGraphText, false));
    const read = vi.fn(async (candidate: PluginSessionLink) => errorRead(candidate, "not-found"));

    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);

    expect(result).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(result.artifact).toBeUndefined();
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("rejects a graph-like probe when the full read is SOURCE-STRING", async () => {
    const link = linkFor("/tmp/graph-like-source", 4);
    const probe = vi.fn(async (candidate: PluginSessionLink) => graphProbe(candidate, BUILD_U, true));
    const read = vi.fn(async (candidate: PluginSessionLink) => graphArtifact(candidate, SOURCE_STRING));
    const result = await resolveLatestGraph(snapshotWith([link]), probe, read);
    expect(result).toEqual({ status: "empty" });
    expect(read).toHaveBeenCalledExactlyOnceWith(link);
  });

  it("treats a newer accepted-text full-read failure as terminal", async () => {
    const newerAcceptedText = linkFor("/tmp/newer-accepted.txt", 30);
    const probeAcceptedThenFail = vi.fn(async (link: PluginSessionLink) => graphProbe(link, nonPmGraphText, true));
    const readFails = vi.fn(async (link: PluginSessionLink) => errorRead(link, "not-found"));
    const result = await resolveLatestGraph(snapshotWith([newerAcceptedText, pmFullRenderLink]), probeAcceptedThenFail, readFails);
    expect(result).toMatchObject({ status: "error", error: { code: "not-found" } });
    expect(readFails).toHaveBeenCalledTimes(1);
  });

  it("labels an older successful graph as latest readable graph after a newer probe failure", async () => {
    const newerDenied = linkFor("/tmp/newer-denied.txt", 30);
    const probeDeniedThenGraph = vi.fn(async (link: PluginSessionLink) => link === newerDenied
      ? errorProbe(link, "denied")
      : graphProbe(link, BUILD_U));
    const result = await resolveLatestGraph(snapshotWith([newerDenied, pmFullRenderLink]), probeDeniedThenGraph, readGraph);
    expect(result).toMatchObject({ status: "ready", title: "latest readable graph", newerUnreadable: { target: newerDenied.target, code: "denied" } });
  });

  it("probes strictly sequentially with the resolver byte limit", async () => {
    const links = [linkFor("/tmp/first.txt", 2), linkFor("/tmp/second.txt", 1)];
    const probe = vi.fn(async (link: PluginSessionLink, options?: { maxBytes?: number }) => {
      expect(options).toEqual({ maxBytes: 8192 });
      return graphProbe(link, nonPmGraphText, true);
    });
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, "ordinary text"));
    const result = await resolveLatestGraph(snapshotWith([links[0]!, links[1]!]), probe, read);
    expect(probe).toHaveBeenNthCalledWith(1, links[0], { maxBytes: 8192 });
    expect(probe).toHaveBeenNthCalledWith(2, links[1], { maxBytes: 8192 });
    expect(result.status).toBe("empty");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops after the probe budget without claiming a latest graph", async () => {
    const links = Array.from({ length: 25 }, (_, index) => linkFor(`/tmp/probe-${String(index)}.txt`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => errorProbe(link, "unsupported"));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, nonPmGraphText));
    const result = await resolveLatestGraph(snapshotWith(links), probe, read);
    expect(probe).toHaveBeenCalledTimes(24);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "probe-budget" });
    expect(result.title).toBeUndefined();
  });

  it("stops at the read cap for complete prose before reaching an older graph", async () => {
    const newer = Array.from({ length: 24 }, (_, index) => linkFor(`/tmp/prose-${String(index)}`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, link === pmFullRenderLink ? BUILD_U : "ordinary prose"));

    const result = await resolveLatestGraph(snapshotWith([...newer, pmFullRenderLink]), probe, read);

    expect(probe).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.title).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(8);
  });

  it("stops after the full-read budget without claiming a latest graph", async () => {
    const links = Array.from({ length: 10 }, (_, index) => linkFor(`/tmp/read-${String(index)}.txt`, 100 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => graphProbe(link, nonPmGraphText, true));
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, "ordinary text"));
    const result = await resolveLatestGraph(snapshotWith(links), probe, read);
    expect(read).toHaveBeenCalledTimes(8);
    expect(result).toMatchObject({ status: "incomplete", incompleteReason: "read-budget" });
    expect(result.title).toBeUndefined();
  });

  it("allows the final permitted full read to publish a graph", async () => {
    const links = Array.from({ length: 8 }, (_, index) => linkFor(`/tmp/final-${String(index)}.txt`, 100 - index));
    const final = links[7];
    if (final === undefined) throw new Error("Expected final candidate");
    const result = await resolveLatestGraph(
      snapshotWith(links),
      async (link) => graphProbe(link, nonPmGraphText, true),
      async (link) => graphArtifact(link, link === final ? nonPmGraphText : "ordinary text"),
    );
    expect(result).toMatchObject({ status: "ready", link: final });
  });

  it.each(CORE_GRAPH_FIXTURES.filter(({ expected }) => expected === "empty"))("rejects the complete non-graph fixture $id", async (fixture) => {
    const result = await resolveFixture(fixture);
    expect(result.status).toBe("empty");
    expect(result.link).toBeUndefined();
    expect(result.title).toBeUndefined();
  });

  it.each(CORE_GRAPH_FIXTURES.filter(({ expected }) => expected === "ready"))("accepts the complete generic graph fixture $id", async (fixture) => {
    const result = await resolveFixture(fixture);
    expect(result.status).toBe("ready");
    expect(result.text).toBe(fixture.text);
    expect(result.artifact?.text).toBe(fixture.text);
  });

  it("removes exactly one leading BOM for classification and preserves both BOM code points in ready text", async () => {
    const single = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-BUILD-U");
    const doubled = CORE_GRAPH_FIXTURES.find(({ id }) => id === "DOUBLE-BOM-BUILD-U");
    const payload = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-PAYLOAD-BUILD-U");
    if (single === undefined || doubled === undefined || payload === undefined) throw new Error("Missing pinned BOM fixture");
    expect((await resolveFixture(single)).text).toBe(single.text);
    expect(doubled.text.startsWith("\uFEFF\uFEFFBuild progress")).toBe(true);
    expect(await resolveFixture(doubled)).toEqual({ status: "empty" });
    const ready = await resolveFixture(payload);
    expect(ready.status).toBe("ready");
    expect(ready.text).toBe("\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(ready.artifact?.text).toBe(payload.text);
    expect(ready.text?.match(/\uFEFF/gu)).toHaveLength(2);
  });

  it.each([
    ["named numeric fraction", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
    ["named total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/total\n", "ready"],
    ["equals named field", "├─ contracts done\n└─ tests pending\nPROGRESS done = 3/4\n", "ready"],
    ["multiple numeric fields", "├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4 | pending: 1/4\n", "ready"],
    ["case-insensitive heading", "pRoGrEsS graph\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["exact-case meter prefix", "├─ contracts done\n└─ tests pending\nProgress [██] 100%\n", "ready"],
    ["lowercase meter prefix is rejected", "├─ contracts done\n└─ tests pending\nprogress [██] 100%\n", "empty"],
    ["meter prefix requires its literal space", "├─ contracts done\n└─ tests pending\nProgress[██] 100%\n", "empty"],
    ["one selected rail between rows", "Build progress\n├─ contracts done\n│\n└─ tests pending\n", "ready"],
    ["multiple selected rails between rows", "Build progress\n├─ contracts done\n│\n│\n└─ tests pending\n", "ready"],
    ["selected rail run after the final row is rejected", "Build progress\n├─ contracts done\n└─ tests pending\n│\n│\n", "empty"],
    ["rail from the other family is rejected", "Build progress\n+- contracts done\n│\n+- tests pending\n", "empty"],
    ["additional Unicode branch-marker dashes are allowed", "Build progress\n├── contracts done\n└── tests pending\n", "ready"],
    ["wrong Unicode branch-marker dash is rejected", "Build progress\n├- contracts done\n└─ tests pending\n", "empty"],
    ["evidence after all rows", "Build progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n", "ready"],
    ["evidence before final row", "Build progress\n├─ contracts done\nPROGRESS done: 3/4\n└─ tests pending\n", "empty"],
    ["mixed tree row families", "Build progress\n├─ contracts done\n+- tests pending\n", "empty"],
    ["mixed meter cell families", "├─ contracts done\n└─ tests pending\n[##██]\n", "empty"],
    ["bare total suffix", "├─ contracts done\n└─ tests pending\nPROGRESS 3/total\n", "empty"],
    ["ASCII rule with Unicode rows", "Build progress\n---\n├─ contracts done\n└─ tests pending\n", "empty"],
    ["Unicode closing rule with ASCII rows", "Build progress\n+- contracts done\n+- tests pending\n───\n", "empty"],
    ["LF separators remain valid", "Build progress\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["CRLF separators remain valid", "Build progress\r\n├─ contracts done\r\n└─ tests pending\r\n", "ready"],
    ["lone CR is rejected as a control", "Build progress\r├─ contracts done\n└─ tests pending\n", "empty"],
    ["positive zero-padded graph number", "Graph #0007\n├─ contracts done\n└─ tests pending\n", "ready"],
    ["zero graph number", "Graph #0000\n├─ contracts done\n└─ tests pending\n", "empty"],
  ] as const)("pins generic summary order and syntax for %s", async (_name, text, expected) => {
    expect((await resolveText(text)).status).toBe(expected);
  });

  it.each([
    ["outer whitespace and trailing spaces", " \nBuild progress  \n├─ contracts done \n└─ tests pending  \n \n", "ready"],
    ["plain outer fence", "```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "ready"],
    ["plaintext outer fence", "```plaintext\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "ready"],
    ["unclosed fence", "```text\nBuild progress\n├─ contracts done\n└─ tests pending\n", "empty"],
    ["nested fence", "```text\n```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n```\n", "empty"],
    ["second fenced block", "```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n```\nBuild progress\n├─ contracts done\n└─ tests pending\n```\n", "empty"],
    ["Unicode opening and closing rules", "Graph\n───\n├─ contracts done\n└─ tests pending\n───\n", "ready"],
    ["ASCII rules and selected rails", "Graph\n---\n+- contracts done\n|\n|\n+- tests pending\n---\n", "ready"],
    ["summary after closing rule", "───\n├─ contracts done\n└─ tests pending\n───\ndone 3, pending=1\n", "ready"],
    ["two-space and dot summary separators", "├─ contracts done\n└─ tests pending\ncomplete:3  total:4 · unknown:0\n", "ready"],
    ["empty branch label", "Graph\n├─  \n└─ tests pending\n", "empty"],
    ["status words confined to labels", "├─ progress done: 3/4 | 75%\n└─ progress pending: 1/4\n", "empty"],
    ["prose percentage", "├─ contracts done\n└─ tests pending\nThe work is 50% complete\n", "empty"],
    ["single meter cell", "├─ contracts done\n└─ tests pending\n[█]\n", "empty"],
    ["out-of-range meter percentage", "├─ contracts done\n└─ tests pending\n[██] 101%\n", "empty"],
    ["rule before final row", "Graph\n├─ contracts done\n───\n└─ tests pending\n", "empty"],
    ["rule after summary", "Graph\n├─ contracts done\n└─ tests pending\ndone:3/4\n───\n", "empty"],
    ["tab in label", "Graph\n├─ contracts\tdone\n└─ tests pending\n", "empty"],
    ["NUL in label", "Graph\n├─ contracts\u0000done\n└─ tests pending\n", "empty"],
    ["DEL in label", "Graph\n├─ contracts\u007fdone\n└─ tests pending\n", "empty"],
    ["unpaired high surrogate", "Graph\n├─ contracts\ud800done\n└─ tests pending\n", "empty"],
    ["unpaired low surrogate", "Graph\n├─ contracts\udc00done\n└─ tests pending\n", "empty"],
    ["Unicode scalar and literal escaped payload", "Graph\n├─ contracts 🧪\n└─ tests \\u{0009}\n", "ready"],
    ["Unicode line separator inside a label", "Graph\n├─ contracts\u2028done\n└─ tests pending\n", "ready"],
    ["Unicode paragraph separator inside an ASCII label", "Graph\n+- contracts\u2029done\n+- tests pending\n", "ready"],
  ] as const)("pins complete generic envelope and payload for %s", async (_name, text, expected) => {
    const result = await resolveText(text);
    expect(result.status).toBe(expected);
    if (expected === "ready") expect(result.text).toBe(text);
  });

  it("requires complete graph layout and independent evidence and leaves title absent for graphless results", async () => {
    const graphlessTexts = [
      "graph #12",
      "│ one branch",
      "[░░]",
      "done: 1/2",
      PIPES,
    ];
    for (const text of graphlessTexts) {
      const link = linkFor(`/tmp/${String(text.length)}.txt`, 10);
      const result = await resolveLatestGraph(snapshotWith([link]), async (candidate) => graphProbe(candidate, text), async (candidate) => graphArtifact(candidate, text));
      expect(result).toMatchObject({ status: "empty" });
      expect(result.title).toBeUndefined();
    }
    const graphlessLink = linkFor("/tmp/progress-12.txt", 10);
    const graphless = await resolveLatestGraph(snapshotWith([graphlessLink]), async (candidate) => graphProbe(candidate, graphlessPmNamedText), async (candidate) => graphArtifact(candidate, graphlessPmNamedText));
    expect(graphless).toMatchObject({ status: "empty" });
    expect(graphless.title).toBeUndefined();
  });

  it("reads URLs and one-pass encoded file targets through the provided service", async () => {
    const urlLink = linkFor(urlGraphTarget, 4, "url");
    const encoded = linkFor("file:///tmp/a%20b.txt", 3, "file");
    const read = vi.fn(async (link: PluginSessionLink) => graphArtifact(link, nonPmGraphText));
    const result = await resolveLatestGraph(snapshotWith([urlLink, encoded]), async (link) => graphProbe(link, nonPmGraphText, true), read);
    expect(result.status).toBe("ready");
    expect(read).toHaveBeenCalledWith(urlLink);
    expect(read).not.toHaveBeenCalledWith(encoded);
    expect(encoded.target).toBe("file:///tmp/a%20b.txt");
  });

  it("arbitrates unsupported, denied, network, cors, status, and too-large probe failures", async () => {
    const codes: PluginSessionArtifactErrorCode[] = ["unsupported", "denied", "network", "cors", "status", "too-large"];
    const links = codes.map((code, index) => linkFor(`/tmp/${code}.txt`, 20 - index));
    const probe = vi.fn(async (link: PluginSessionLink) => errorProbe(link, codes.find((code) => link.target.includes(code)) ?? "unavailable"));
    const result = await resolveLatestGraph(snapshotWith(links), probe, async (link) => graphArtifact(link, nonPmGraphText));
    expect(result).toMatchObject({ status: "error", error: { code: "unsupported" } });
    expect(result.title).toBeUndefined();
  });

  it.each(["not-found", "denied", "network", "status"] as const)("returns a full-read %s failure terminally", async (code) => {
    const newer = linkFor(`/tmp/accepted-${code}.txt`, 4);
    const older = linkFor("/tmp/older-graph.txt", 3);
    const result = await resolveLatestGraph(
      snapshotWith([newer, older]),
      async (link) => graphProbe(link, nonPmGraphText, true),
      async (link) => errorRead(link, code),
    );
    expect(result).toMatchObject({ status: "error", error: { code } });
  });

  it.each([
    ["two tokens with the first fingerprint", [F, "digest"], F, false],
    ["two tokens with the second fingerprint", [F, "digest"], "digest", true],
    ["three tokens", ["a".repeat(64), F, "digest"], F, true],
    ["three tokens with another second token", [F, "a".repeat(64), "digest"], F, false],
    ["one token", ["digest"], "digest", false],
  ] as const)("verifies the second filename token for %s", async (_name, values, recorded, verified) => {
    const digest = createHash("sha256").update(nonPmGraphText).digest("hex");
    const tokens = values.map((value) => value === "digest" ? digest : value);
    const candidate = {
      ...linkFor(`/tmp/graph-${tokens.join("_")}.txt`, 4),
      verification: { digest, fingerprint: recorded === "digest" ? digest : recorded, ordinal: { message: 4, part: 0, match: 0 } },
    };
    const result = await resolveLatestGraph(snapshotWith([candidate]), probeText, async (link) => graphArtifact(link, nonPmGraphText, digest));
    expect(result).toMatchObject({ status: "ready", verified, artifact: { sha256: digest } });
  });

  it("verifies filename tokens around an escaped literal delimiter", async () => {
    const digest = createHash("sha256").update(nonPmGraphText).digest("hex");
    const candidate = {
      ...linkFor(`/tmp/graph-${"a".repeat(64)}\\#${F}_${digest}.txt`, 4),
      verification: { digest, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } },
    };
    await expect(resolveLatestGraph(snapshotWith([candidate]), probeText, async (link) => graphArtifact(link, nonPmGraphText, digest)))
      .resolves.toMatchObject({ status: "ready", verified: true });
  });

  it.each([
    ["digest mismatch", "b".repeat(64), true, false],
    ["matching digest without fingerprint", "a".repeat(64), false, true],
    ["uppercase artifact digest", "A".repeat(64), true, true],
  ] as const)("reports verification for %s", async (_name, artifactDigest, hasFingerprint, expected) => {
    const token = "a".repeat(64);
    const candidate = {
      ...linkFor(`/tmp/graph-${token}-${token}.txt`, 1),
      verification: {
        digest: token,
        ...(hasFingerprint ? { fingerprint: token } : {}),
        ordinal: { message: 1, part: 0, match: 0 },
      },
    };
    const result = await resolveLatestGraph(
      snapshotWith([candidate]),
      async (link) => graphProbe(link, BUILD_U),
      async (link) => graphArtifact(link, BUILD_U, artifactDigest),
    );

    expect(result.status).toBe("ready");
    expect(result.verified).toBe(expected);
  });

  it("verifies fingerprint and digest tokens around escaped markers and URL suffixes", async () => {
    const digest = "d".repeat(64);
    const fingerprint = "f".repeat(64);
    const candidate = {
      ...linkFor(`/tmp/graph-${"a".repeat(64)}\\#${fingerprint}\\?${digest}.txt?download=1#latest`, 1),
      verification: { digest, fingerprint, ordinal: { message: 1, part: 0, match: 0 } },
    };

    await expect(resolveLatestGraph(
      snapshotWith([candidate]),
      async (link) => graphProbe(link, BUILD_U),
      async (link) => graphArtifact(link, BUILD_U, digest.toUpperCase()),
    )).resolves.toMatchObject({ status: "ready", verified: true });
  });

  it("uses exact verification bytes and filename evidence", async () => {
    const filenameDigestOnly = { ...linkFor(`/tmp/report-${D}.txt`, 4), verification: { digest: D, ordinal: { message: 4, part: 0, match: 0 } } };
    const adjacentAgree = { ...linkFor(`/tmp/report-${"a".repeat(64)}-${F}-${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const adjacentDisagree = { ...adjacentAgree, verification: { ...adjacentAgree.verification, fingerprint: "a".repeat(64) } };
    const nonAdjacent = { ...linkFor(`/tmp/report-${"a".repeat(64)}-${F}-middle-${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const multiToken = { ...linkFor(`/tmp/report-${"a".repeat(64)}_${F}_middle_${D}.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const wrongBytes = { ...adjacentAgree, verification: { ...adjacentAgree.verification } };
    const malformed = { ...linkFor(`/tmp/report-${F}-not-a-digest.txt`, 4), verification: { digest: D, fingerprint: F, ordinal: { message: 4, part: 0, match: 0 } } };
    const resolve = (link: PluginSessionLink, sha256 = D) => resolveLatestGraph(snapshotWith([link]), async (candidate) => graphProbe(candidate, nonPmGraphText, true), async (candidate) => graphArtifact(candidate, nonPmGraphText, sha256));

    await expect(resolve(filenameDigestOnly)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(adjacentAgree)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(adjacentDisagree)).resolves.toMatchObject({ status: "ready", verified: false });
    await expect(resolve(nonAdjacent)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(multiToken)).resolves.toMatchObject({ status: "ready", verified: true });
    await expect(resolve(wrongBytes, "b".repeat(64))).resolves.toMatchObject({ status: "ready", verified: false });
    await expect(resolve(malformed)).resolves.toMatchObject({ status: "ready", verified: false });
  });

  it("preserves the exact fixture evidence inputs", () => {
    expect(pmCitationMessage).toContain(F);
    expect(BUILD_U).toContain("PROGRESS done: 3/4");
  });
});
