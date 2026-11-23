import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const publicSource = readFileSync(new URL("./plugin-api.ts", import.meta.url), "utf8");
const clientSource = readFileSync(new URL("./client/src/plugins/types.ts", import.meta.url), "utf8");
const declarationStub = readFileSync(new URL("../plugin-api.d.ts", import.meta.url), "utf8");

const sharedDeclarations = [
  "PluginHostCapabilities",
  "PluginRuntimeContext",
  "SessionLinkOrdinal",
  "PluginSessionLinkSnapshot",
  "PluginSessionLink",
  "PluginSessionProbeResult",
  "PluginSessionArtifactErrorCode",
  "PluginSessionArtifactResult",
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

describe("plugin API session-link declaration parity", () => {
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
