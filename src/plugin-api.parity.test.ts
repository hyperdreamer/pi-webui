import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const publicSource = readFileSync(new URL("./plugin-api.ts", import.meta.url), "utf8");
const clientSource = readFileSync(new URL("./client/src/plugins/types.ts", import.meta.url), "utf8");
const declarationStub = readFileSync(new URL("../plugin-api.d.ts", import.meta.url), "utf8");
const approvedSpec = readFileSync(new URL("../docs/superpowers/specs/2026-11-22-activity-rail-linked-graph-spec.md", import.meta.url), "utf8");
const approvedTypes = [...approvedSpec.matchAll(/```ts\n([\s\S]*?)```/gu)].map((match) => match[1]).join("\n")
  .replace(`export interface PluginSessionLinks {
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(
    link: PluginSessionLink,
    options?: { maxBytes?: number; signal?: AbortSignal },
  ): Promise<PluginSessionProbeResult>;
  read(
    link: PluginSessionLink,
    options?: { bypassCache?: boolean; signal?: AbortSignal },
  ): Promise<PluginSessionArtifactResult>;
}`, `export interface PluginSessionProbeOptions {
  readonly maxBytes?: number;
  readonly bypassCache?: boolean;
  readonly signal?: AbortSignal;
}

export interface PluginSessionLinks {
  snapshot(): PluginSessionLinkSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  probe(link: PluginSessionLink, options?: PluginSessionProbeOptions): Promise<PluginSessionProbeResult>;
  read(link: PluginSessionLink, options?: PluginSessionProbeOptions): Promise<PluginSessionArtifactResult>;
}`);
const sharedSource = readFileSync(new URL("./shared/sessionLinks.ts", import.meta.url), "utf8");
const wireSource = readFileSync(new URL("./shared/apiTypes.ts", import.meta.url), "utf8");
const resolverSource = readFileSync(new URL("../pi-webui-plugins/session-graph/graphResolver.ts", import.meta.url), "utf8");

const sharedDeclarations = [
  "PluginHostCapabilities",
  "PluginRuntimeContext",
  "SessionLinkOrdinal",
  "PluginSessionLinkSnapshot",
  "PluginSessionLink",
  "PluginSessionProbeResult",
  "PluginSessionArtifactErrorCode",
  "PluginSessionArtifactResult",
  "PluginSessionProbeOptions",
  "PluginSessionLinks",
];

function declarations(source: string): Map<string, string> {
  const file = ts.createSourceFile("types.ts", source, ts.ScriptTarget.Latest, true);
  const result = new Map<string, string>();
  for (const node of file.statements) {
    if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) continue;
    if (!sharedDeclarations.includes(node.name.text)) continue;
    if (node.name.text === "PluginHostCapabilities" || node.name.text === "PluginRuntimeContext") {
      if (!ts.isInterfaceDeclaration(node)) continue;
      const member = node.members.find((item) => item.name?.getText(file) === "sessionLinks");
      if (member) result.set(node.name.text, member.getFullText(file).trim());
    } else {
      result.set(node.name.text, node.getText(file));
    }
  }
  return result;
}

function approvedDeclarations(source: string, names: readonly string[]): Map<string, string> {
  const file = ts.createSourceFile("contracts.ts", source, ts.ScriptTarget.Latest, true);
  const printer = ts.createPrinter({ removeComments: true });
  const result = new Map<string, string>();
  for (const node of file.statements) {
    if ((!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) || !names.includes(node.name.text)) continue;
    result.set(node.name.text, printer.printNode(ts.EmitHint.Unspecified, node, file));
  }
  return result;
}

function helperSignature(source: string, name: string) {
  const file = ts.createSourceFile("helpers.ts", source, ts.ScriptTarget.Latest, true);
  const declaration = file.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (declaration === undefined) throw new Error(`Missing helper ${name}`);
  return {
    parameters: declaration.parameters.map((parameter) => parameter.getText(file)),
    returns: declaration.type?.getText(file),
  };
}

describe("plugin API session-link declaration parity", () => {
  it("matches the approved link declarations and helper signatures", () => {
    const publicNames = sharedDeclarations.filter((name) => name !== "PluginHostCapabilities" && name !== "PluginRuntimeContext");
    const expected = approvedDeclarations(approvedTypes, publicNames);
    expect(expected.size).toBe(publicNames.length);
    expect(approvedDeclarations(publicSource, publicNames)).toEqual(expected);
    expect(approvedDeclarations(clientSource, publicNames)).toEqual(expected);
    const ordinalShape = /export interface SessionLinkOrdinal (\{[^}]+\})/u.exec(wireSource)?.[1];
    if (ordinalShape === undefined) throw new Error("Missing wire ordinal declaration");
    const expandedWire = wireSource.replaceAll(": SessionLinkOrdinal", `: ${ordinalShape}`);
    expect(approvedDeclarations(expandedWire, ["SessionLinkRecord"])).toEqual(approvedDeclarations(approvedTypes, ["SessionLinkRecord"]));
    expect(approvedDeclarations(sharedSource, ["RawLinkMatch"])).toEqual(approvedDeclarations(approvedTypes, ["RawLinkMatch"]));
    expect(helperSignature(sharedSource, "canonicalSessionLinkTarget")).toEqual(helperSignature(approvedTypes, "canonicalSessionLinkTarget"));
    expect(helperSignature(resolverSource, "resolveLatestGraph")).toEqual(helperSignature(approvedTypes, "resolveLatestGraph"));
  });
  it("compares complete declaration shapes and capability comments", () => {
    const expected = declarations(publicSource);
    expect(expected.size).toBe(sharedDeclarations.length);
    expect(declarations(clientSource)).toEqual(expected);
    expect(declarations(clientSource.replace("occurrences: number", "occurrences: string"))).not.toEqual(expected);
    expect(declarations(clientSource.replace('| "denied"', '| "changed"'))).not.toEqual(expected);
  });
  it("contains the additive capability and mirrored declarations on both public surfaces", () => {
    expect(publicSource).toContain("sessionLinks?: true;");
    expect(clientSource).toContain("sessionLinks?: true;");
    expect(publicSource).toContain("sessionLinks?: PluginSessionLinks;");
    expect(clientSource).toContain("sessionLinks?: PluginSessionLinks;");

    for (const declaration of sharedDeclarations) {
      expect(publicSource).toContain(declaration);
      expect(clientSource).toContain(declaration);
    }
  });

  it("documents the session-link lifecycle and stale-link contracts on both surfaces", () => {
    const semanticComments = [
      "Returns the same frozen object identity until a new revision is published.",
      "Runs listeners after the new snapshot is stored.",
      "Resolves only after the authoritative daemon response has been merged.",
      "May return a truncated successful prefix.",
      "A link with a different session identity or branch epoch returns stale without reading its target.",
    ];
    for (const comment of semanticComments) {
      expect(publicSource).toContain(comment);
      expect(clientSource).toContain(comment);
    }
    expect(publicSource).toContain("Never returns a successful truncated artifact.");
    expect(clientSource).toContain("Never returns a successful truncated artifact.");
  });

  it("keeps the generated declaration stub as the committed re-export", () => {
    expect(declarationStub).toBe('export * from "./dist/plugin-api.js";\n');
  });
});
