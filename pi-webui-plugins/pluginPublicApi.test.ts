import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const requiredPluginDocs = [
  "### Reading links from the selected session",
  "### Reading linked artifacts",
  "capabilities?.sessionLinks === true",
  "sessionLinks",
  "subscribe()",
  "incompleteReason",
  "firstOrdinal",
  "lastOrdinal",
  "probe(link, { maxBytes })",
  "read(link)",
  "pathAccess.allowedPaths",
  "Settings → General → External path access",
  "2 MiB",
  "Refresh",
  "session-graph",
];
const requiredNavigationText = "**Progress graph** appears in the Activity Rail when a session is selected and the host provides the session-link capability.";

const pluginRoot = "pi-webui-plugins";
const forbiddenPatterns = [
  { pattern: /\bfetch\s*\(\s*["'`]\//u, message: "direct browser fetch with absolute URL" },
  { pattern: /["'`][^"'`]*\/api\//u, message: "direct PI WEBUI /api URL" },
  { pattern: /piWebUiInternal/u, message: "legacy internal plugin context" },
  { pattern: /(?:\.\.\/)+src\//u, message: "imports from PI WEBUI source internals" },
];

describe("bundled PI WEBUI plugins", () => {
  it("use public plugin APIs instead of direct PI WEBUI internals", async () => {
    const violations: string[] = [];
    for (const file of await pluginSourceFiles(pluginRoot)) {
      const content = await readFile(file, "utf8");
      for (const { pattern, message } of forbiddenPatterns) {
        if (pattern.test(content)) violations.push(`${file}: ${message}`);
      }
      if (content.includes("piWebUiUnstable") && !content.includes("@hyperdreamer/pi-webui/plugin-api/unstable")) {
        violations.push(`${file}: piWebUiUnstable use without explicit unstable type import`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("documents the session-link capability and bundled Session Graph identity", async () => {
    const pluginDocs = await readFile("docs/plugins.md", "utf8");
    const navigationDocs = await readFile("docs/navigation-panel.md", "utf8");
    for (const text of requiredPluginDocs) expect(pluginDocs).toContain(text);
    expect(pluginDocs).toContain("**Plugin id:** `session-graph`");
    expect(pluginDocs).toContain("**Activity id:** `session.graph`");
    expect(navigationDocs).toContain(requiredNavigationText);
    expect(navigationDocs).toContain("Settings → General → External path access");
    expect(navigationDocs).toContain("**Refresh** rescans the session and rereads the selected artifact.");
  });
});

async function pluginSourceFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...await pluginSourceFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(path);
  }
  return files;
}
