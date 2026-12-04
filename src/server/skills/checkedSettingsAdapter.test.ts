import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CheckedSettingsAdapter,
  CheckedSettingsError,
  canonicalJson,
  configurationScopeForPackageScope,
  type CheckedSettingsManager,
} from "./checkedSettingsAdapter.js";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

const OBSERVED_AT = new Date("2026-11-25T12:34:56.000Z");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

interface DrainedError {
  scope: string;
  error: Error;
}

function manager(overrides: Partial<CheckedSettingsManager> = {}): CheckedSettingsManager {
  let errors: readonly DrainedError[] = [];
  return {
    getGlobalSettings: () => ({ global: true }),
    getProjectSettings: () => ({ project: true }),
    reload: vi.fn(() => Promise.resolve()),
    flush: vi.fn(() => Promise.resolve()),
    drainErrors: vi.fn(() => {
      const drained = errors;
      errors = [];
      return drained;
    }),
    ...overrides,
  };
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

async function settingsFixture(scope: "global" | "project") {
  const root = await mkdtemp(join(tmpdir(), "pi-webui-checked-settings-"));
  temporaryDirectories.push(root);
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  await Promise.all([mkdir(agentDir), mkdir(join(cwd, ".pi"), { recursive: true })]);
  const settingsPath = scope === "global" ? join(agentDir, "settings.json") : join(cwd, ".pi", "settings.json");
  const adapter = new CheckedSettingsAdapter({ now: () => OBSERVED_AT });
  return { adapter, cwd, agentDir, settingsPath };
}

describe("CheckedSettingsAdapter", () => {
  it("flushes the bound manager and treats drained SDK errors as persistence failures", async () => {
    const flush = vi.fn(() => Promise.resolve());
    const drainErrors = vi.fn(() => [{ scope: "global", error: new Error("disk full") }]);
    const settings = manager({ flush, drainErrors });
    const adapter = new CheckedSettingsAdapter({ settingsManager: settings });

    await expect(adapter.flushChecked()).rejects.toBeInstanceOf(CheckedSettingsError);
    expect(flush.mock.calls).toHaveLength(1);
    expect(drainErrors.mock.calls).toHaveLength(1);
  });

  it("drains errors even when flush itself rejects", async () => {
    const flush = vi.fn(() => Promise.reject(new Error("flush rejected")));
    const drainErrors = vi.fn((): DrainedError[] => []);
    const settings = manager({ flush, drainErrors });
    const adapter = new CheckedSettingsAdapter({ settingsManager: settings });
    const operation = adapter.flushChecked();

    await expect(operation).rejects.toBeInstanceOf(CheckedSettingsError);
    await expect(operation).rejects.toThrow("flush rejected");
    expect(drainErrors.mock.calls).toHaveLength(1);
  });

  it("hashes the requested global or project layer from a freshly reloaded manager", async () => {
    const reload = vi.fn(() => Promise.resolve());
    const settings = manager({
      getGlobalSettings: () => ({ z: 1, a: { y: 2, b: 3 } }),
      getProjectSettings: () => ({ project: ["local"] }),
      reload,
    });
    const createSettingsManager = vi.fn(() => settings);
    const adapter = new CheckedSettingsAdapter({ createSettingsManager, now: () => OBSERVED_AT });

    await expect(adapter.observeChecked("global", "/repo", "/agent")).resolves.toEqual({
      configurationScope: "global",
      cwd: "/repo",
      configurationDigest: digest({ a: { b: 3, y: 2 }, z: 1 }),
      observedAt: OBSERVED_AT.toISOString(),
    });
    await expect(adapter.observeChecked("project", "/repo", "/agent")).resolves.toEqual({
      configurationScope: "project",
      cwd: "/repo",
      configurationDigest: digest({ project: ["local"] }),
      observedAt: OBSERVED_AT.toISOString(),
    });
    expect(createSettingsManager).toHaveBeenNthCalledWith(1, "/repo", "/agent");
    expect(reload.mock.calls).toHaveLength(2);
  });

  it("uses canonical JSON key sorting and JSON undefined/null behavior for the digest", async () => {
    const equivalent = manager({
      getGlobalSettings: () => ({
        z: undefined,
        nested: { right: null, left: 1 },
        values: [undefined, null, { b: 2, a: 1 }],
      }),
    });
    const adapter = new CheckedSettingsAdapter({ createSettingsManager: () => equivalent, now: () => OBSERVED_AT });
    const expected = createHash("sha256")
      .update('{"nested":{"left":1,"right":null},"values":[null,null,{"a":1,"b":2}]}', "utf8")
      .digest("hex");

    await expect(adapter.observeChecked("global", "/repo", "/agent")).resolves.toMatchObject({
      configurationDigest: expected,
    });
  });

  it("serializes integer-like keys lexicographically at every object depth", () => {
    const settings = {
      "2": "two",
      "10": "ten",
      custom: { "2": "nested two", "10": "nested ten" },
      values: [{ "2": "second", "10": "first" }, undefined, null],
      omitted: undefined,
    };
    const expectedJson = '{"10":"ten","2":"two","custom":{"10":"nested ten","2":"nested two"},"values":[{"10":"first","2":"second"},null,null]}';
    const serialized = canonicalJson(settings);

    expect(serialized).toBe(expectedJson);
    expect(createHash("sha256").update(serialized, "utf8").digest("hex"))
      .toBe(createHash("sha256").update(expectedJson, "utf8").digest("hex"));
  });

  it("accepts an absent settings layer as empty but rejects malformed or failed reads", async () => {
    const missingFileAdapter = new CheckedSettingsAdapter({
      createSettingsManager: () => manager({ getProjectSettings: () => ({}) }),
      now: () => OBSERVED_AT,
    });
    await expect(missingFileAdapter.observeChecked("project", "/repo", "/agent")).resolves.toMatchObject({
      configurationDigest: digest({}),
    });

    for (const phase of ["construction", "reload", "layer"] as const) {
      let drainCount = 0;
      const failure = { scope: "project", error: new Error(`${phase} failed`) };
      const drainErrors = vi.fn(() => {
        drainCount += 1;
        const failurePhase = phase === "construction" ? 1 : phase === "reload" ? 2 : 3;
        return drainCount === failurePhase ? [failure] : [];
      });
      const settings = manager({
        getProjectSettings: () => phase === "layer" ? ({ retained: true }) : ({ project: true }),
        drainErrors,
      });
      const adapter = new CheckedSettingsAdapter({ createSettingsManager: () => settings });
      await expect(adapter.observeChecked("project", "/repo", "/agent")).rejects.toBeInstanceOf(CheckedSettingsError);
      expect(drainErrors.mock.calls.length).toBeGreaterThanOrEqual(phase === "construction" ? 1 : phase === "reload" ? 2 : 3);
    }
  });

  it("does not let a storage failure hidden by an empty SettingsManager layer authenticate evidence", async () => {
    const createSettingsManager = vi.fn(() => manager());
    const adapter = new CheckedSettingsAdapter({
      createSettingsManager,
      readSettingsFile: (path) => Promise.reject(Object.assign(
        new Error(path === "/agent/settings.json" ? "permission denied" : "missing settings"),
        { code: path === "/agent/settings.json" ? "EACCES" : "ENOENT" },
      )),
    });

    await expect(adapter.observeChecked("global", "/repo", "/agent")).rejects.toBeInstanceOf(CheckedSettingsError);
    expect(createSettingsManager).not.toHaveBeenCalled();
  });

  it.each(["global", "project"] as const)("rejects a %s settings file truncated while the SDK manager is constructed", async (scope) => {
    const { cwd, agentDir, settingsPath } = await settingsFixture(scope);
    await writeFile(settingsPath, "{}");
    const createSettingsManager = vi.fn((managerCwd: string, managerAgentDir: string) => {
      writeFileSync(settingsPath, "");
      return SettingsManager.create(managerCwd, managerAgentDir);
    });
    const adapter = new CheckedSettingsAdapter({ createSettingsManager, now: () => OBSERVED_AT });

    await expect(adapter.observeChecked(scope, cwd, agentDir)).rejects.toMatchObject({
      code: "SKILLS_CATALOG_SETTINGS_UNAVAILABLE",
      statusCode: 503,
      retryable: true,
    });
    expect(createSettingsManager).toHaveBeenCalledOnce();
  });

  it("maps Pi user package scope to global settings scope", () => {
    expect(configurationScopeForPackageScope("user")).toBe("global");
    expect(configurationScopeForPackageScope("global")).toBe("global");
    expect(configurationScopeForPackageScope("project")).toBe("project");
  });
});

describe.each(["global", "project"] as const)("CheckedSettingsAdapter real SDK %s layer", (scope) => {
  it("accepts a missing settings file as an empty layer", async () => {
    const { adapter, cwd, agentDir } = await settingsFixture(scope);

    await expect(adapter.observeChecked(scope, cwd, agentDir)).resolves.toEqual({
      configurationScope: scope,
      cwd,
      configurationDigest: digest({}),
      observedAt: OBSERVED_AT.toISOString(),
    });
  });

  it("accepts an existing valid empty settings object", async () => {
    const { adapter, cwd, agentDir, settingsPath } = await settingsFixture(scope);
    await writeFile(settingsPath, "{}");

    await expect(adapter.observeChecked(scope, cwd, agentDir)).resolves.toMatchObject({
      configurationScope: scope,
      configurationDigest: digest({}),
    });
  });

  it.each([
    ["zero-byte", ""],
    ["whitespace-only", " \t\r\n"],
    ["malformed", "{malformed"],
  ])("rejects an existing %s settings file", async (_kind, content) => {
    const { adapter, cwd, agentDir, settingsPath } = await settingsFixture(scope);
    await writeFile(settingsPath, content);

    await expect(adapter.observeChecked(scope, cwd, agentDir)).rejects.toMatchObject({
      code: "SKILLS_CATALOG_SETTINGS_UNAVAILABLE",
      statusCode: 503,
      retryable: true,
    });
  });

  it("preserves supported leading BOM handling and SDK settings migrations", async () => {
    const { adapter, cwd, agentDir, settingsPath } = await settingsFixture(scope);
    await writeFile(settingsPath, '\uFEFF{"queueMode":"one-at-a-time","skills":{"enableSkillCommands":false,"customDirectories":["/custom"]}}');

    await expect(adapter.observeChecked(scope, cwd, agentDir)).resolves.toMatchObject({
      configurationDigest: digest({ enableSkillCommands: false, skills: ["/custom"], steeringMode: "one-at-a-time" }),
    });
  });

  it("hashes lexicographically ordered integer-like keys through real settings observations", async () => {
    const { adapter, cwd, agentDir, settingsPath } = await settingsFixture(scope);
    await writeFile(settingsPath, '{"2":"two","10":"ten","custom":{"2":"nested two","10":"nested ten"},"values":[{"2":"second","10":"first"},null,null]}');
    const expectedJson = '{"10":"ten","2":"two","custom":{"10":"nested ten","2":"nested two"},"values":[{"10":"first","2":"second"},null,null]}';

    await expect(adapter.observeChecked(scope, cwd, agentDir)).resolves.toMatchObject({
      configurationScope: scope,
      configurationDigest: createHash("sha256").update(expectedJson, "utf8").digest("hex"),
    });
  });
});
