import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  CheckedSettingsAdapter,
  CheckedSettingsError,
  configurationScopeForPackageScope,
  type CheckedSettingsManager,
} from "./checkedSettingsAdapter.js";

const OBSERVED_AT = new Date("2026-11-25T12:34:56.000Z");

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

  it("maps Pi user package scope to global settings scope", () => {
    expect(configurationScopeForPackageScope("user")).toBe("global");
    expect(configurationScopeForPackageScope("global")).toBe("global");
    expect(configurationScopeForPackageScope("project")).toBe("project");
  });
});
