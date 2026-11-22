import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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

describe("plugin API session-link declaration parity", () => {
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

  it("keeps the generated declaration stub as the committed re-export", () => {
    expect(declarationStub).toBe('export * from "./dist/plugin-api.js";\n');
  });
});
