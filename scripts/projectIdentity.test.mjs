import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const packageManifest = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));

describe("project identity", () => {
  it("publishes PI WEBUI package executables", () => {
    expect(packageManifest.name).toBe("@hyperdreamer/pi-webui");
    expect(packageManifest.bin).toEqual({
      "pi-webui": "dist/cli.js",
      "pi-webui-server": "dist/server/index.js",
      "pi-webui-sessiond": "dist/server/sessiond.js",
    });
  });

  it("credits Federico Jaramillo Martinez and HyperDreamer as package authors while retaining the PI WEBUI repository identity", () => {
    expect(packageManifest.author).toBe("Federico Jaramillo Martinez and HyperDreamer");
    expect(packageManifest.repository).toEqual({
      type: "git",
      url: "git+https://github.com/hyperdreamer/pi-webui.git",
    });
    expect(packageManifest.bugs).toEqual({
      url: "https://github.com/hyperdreamer/pi-webui/issues",
    });
  });

  it("keeps the embedded Pi SDK dependencies aligned with its supported peer series", () => {
    expect(packageManifest.devDependencies).toMatchObject({
      "@earendil-works/pi-agent-core": "^1.10.0",
      "@earendil-works/pi-ai": "^1.10.0",
      "@earendil-works/pi-coding-agent": "^1.10.0",
    });
    expect(packageManifest.peerDependencies).toMatchObject({
      "@earendil-works/pi-agent-core": ">=1.10.0 <2",
      "@earendil-works/pi-ai": ">=1.10.0 <2",
      "@earendil-works/pi-coding-agent": ">=1.10.0 <2",
    });
  });

  it("keeps the documented Pi Coding Agent requirement aligned with the supported peer range", () => {
    // Each user-facing surface states the Pi version users must satisfy. Deriving the range from
    // the peer dependency keeps a future Pi bump from updating package.json while these drift.
    const supportedRange = packageManifest.peerDependencies["@earendil-works/pi-coding-agent"];
    const escapedRange = supportedRange.replaceAll(">", "&gt;").replaceAll("<", "&lt;");

    expect(readFileSync(join(repositoryRoot, "README.md"), "utf8")).toContain(`Pi Coding Agent \`${supportedRange}\``);
    expect(readFileSync(join(repositoryRoot, "docs", "install.html"), "utf8")).toContain(
      `Pi Coding Agent <code>${escapedRange}</code>`,
    );
    expect(readFileSync(join(repositoryRoot, "docs", "index.html"), "utf8")).toContain(
      `Pi Coding Agent ${supportedRange}`,
    );
  });

  it("uses fast local defaults while preserving serial final verification", () => {
    expect(packageManifest.scripts).toMatchObject({
      test: "vitest run --config vitest.config.ts --maxWorkers=4",
      "test:fast": "vitest run --config vitest.config.ts --maxWorkers=4",
      "test:serial": "vitest run --config vitest.config.ts --maxWorkers=1",
      "verify:fast": "npm run typecheck && npm run lint && npm run knip && npm run test:fast",
      verify: "npm run typecheck && npm run lint && npm run knip && npm run test:serial",
      prepublishOnly: "npm run verify",
    });
  });

  it("ships MathJax and its attribution notice", () => {
    expect(packageManifest.dependencies).toMatchObject({ "mathjax-full": "^3.2.2" });
    expect(packageManifest.devDependencies).toMatchObject({ mathjax: "^3.2.2" });
    expect(packageManifest.files).toContain("THIRD_PARTY_NOTICES.md");
    const notice = readFileSync(join(repositoryRoot, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(notice).toContain("MathJax 3.2.2");
    expect(notice).toContain("Apache License");
    expect(notice).not.toContain("KaTeX");
  });

  it("uses PI WEBUI plugin and extension paths", () => {
    expect(existsSync(join(repositoryRoot, "pi-webui-plugins"))).toBe(true);
    const legacyPluginDirectory = ["pi", "web-plugins"].join("-");
    expect(existsSync(join(repositoryRoot, legacyPluginDirectory))).toBe(false);
    expect(existsSync(join(repositoryRoot, "extensions", "pi-webui.ts"))).toBe(true);
    expect(existsSync(join(repositoryRoot, "pi-webui-plugins", "updates", "pi-webui-plugin.ts"))).toBe(true);
  });
});
