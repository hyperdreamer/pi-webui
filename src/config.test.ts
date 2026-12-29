import { chmodSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_UPLOAD_BYTES, DEFAULT_UPLOADS_FOLDER, agentDirEnvSource, agentSessionDirEnvKeys, effectiveAgentConfig, effectivePiWebUiConfig, examplePiWebUiConfig, hasAgentDirEnvOverride, hasAgentSessionDirEnvOverride, loadPiWebUiConfig, maxUploadBytes, parseAllowedOriginsConfig, parseSessionNamingConfig, parseSpeechInputConfig, parseUtilityModelsConfig, replacePiWebUiModelTiers, replacePiWebUiUtilityModels, savePiWebUiConfig, spawnSessionsEnabled, subsessionsEnabled, type PiWebUiConfig, type PiWebUiConfigFileOperations, type SavePiWebUiConfigOptions } from "./config.js";
import { UTILITY_MODEL_SESSION_ONLY } from "./shared/apiTypes.js";
import { SESSION_NAMING_MAX_LENGTH_LIMIT, SESSION_NAMING_PROMPT_MAX_LENGTH } from "./shared/sessionNaming.js";
import type { UtilityModelSettings, UtilityModelSettingsResponse, UtilityModelSettingsUpdate } from "./shared/apiTypes.js";
import type { ModelTierLadder } from "./server/sessions/modelTierRegistry.js";

let tempDir: string;
let configPath: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "pi-webui-config-test-"));
  configPath = join(tempDir, "config.json");
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("PI WEBUI config persistence", () => {
  it("writes and reads the configured PI WEBUI config path", () => {
    const requestedConfig = {
      host: "0.0.0.0",
      port: 9000,
      allowedHosts: ["example.local"],
      shortcuts: { "core:view.chat": "mod+1", "core:session.stop": null },
      plugins: { "workspace-tasks": { enabled: false, settings: { configPath: ".pi-webui/tasks.json" } } },
      pathAccess: { allowedPaths: ["/tmp", "~/SDKs"] },
      uploads: { defaultFolder: "manual\\incoming" },
    };
    const normalizedConfig = {
      ...requestedConfig,
      uploads: { defaultFolder: "manual/incoming" },
    };

    const saved = savePiWebUiConfig(requestedConfig, testOptions());

    expect(saved).toEqual({ path: configPath, exists: true, config: normalizedConfig });
    expect(loadPiWebUiConfig(testOptions())).toEqual(saved);
  });

  it("preserves unrelated config keys while replacing managed keys", async () => {
    await writeFile(configPath, `${JSON.stringify({ host: "old", port: 8808, allowedHosts: true, plugins: { info: { enabled: false } }, pathAccess: { allowedPaths: ["/old"] }, uploads: { defaultFolder: "old" }, future: { enabled: true } }, null, 2)}\n`, "utf8");

    savePiWebUiConfig({ port: 9000, allowedHosts: [], pathAccess: { allowedPaths: ["/new"] }, uploads: { defaultFolder: "new" } }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ future: { enabled: true }, port: 9000, allowedHosts: [], pathAccess: { allowedPaths: ["/new"] }, uploads: { defaultFolder: "new" } });
  });

  it("rejects invalid plugin config", async () => {
    await writeFile(configPath, `${JSON.stringify({ plugins: { info: { enabled: "no" } } }, null, 2)}\n`, "utf8");

    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config plugin enabled values must be booleans");
  });

  it("rejects invalid path access config", async () => {
    await writeFile(configPath, `${JSON.stringify({ pathAccess: { allowedPaths: [""] } }, null, 2)}\n`, "utf8");

    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config pathAccess.allowedPaths must be an array of non-empty strings");
  });

  it("persists and reads maxUploadBytes", () => {
    savePiWebUiConfig({ maxUploadBytes: 1234 }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.maxUploadBytes).toBe(1234);
  });

  it("persists and reads the complete model tier ladder", () => {
    const modelTiers = validModelTiers();
    savePiWebUiConfig({ modelTiers }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.modelTiers).toEqual(modelTiers);
  });

  it("preserves unrelated keys while replacing the model tier ladder", async () => {
    await writeFile(configPath, `${JSON.stringify({ future: { enabled: true }, modelTiers: { stale: true } }, null, 2)}\n`, "utf8");

    const modelTiers = validModelTiers();
    savePiWebUiConfig({ modelTiers }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ future: { enabled: true }, modelTiers });
  });

  it("preserves all unrelated recognized keys when replacing only the model tier ladder", async () => {
    const originalConfig = {
      host: "0.0.0.0",
      port: 9000,
      allowedHosts: ["example.local"],
      shortcuts: { "core:view.chat": "mod+1" },
      plugins: { "workspace-tasks": { enabled: false, settings: { configPath: ".pi-webui/tasks.json" } } },
      pathAccess: { allowedPaths: ["/tmp"] },
      uploads: { defaultFolder: "uploads" },
      maxUploadBytes: 1234,
      spawnSessions: false,
      subsessions: true,
      agent: { command: "acme-agent", dir: join(tempDir, "agent") },
      modelTiers: validModelTiers(),
    };
    const replacement = validModelTiers();
    replacement.standard = { model: { provider: "acme", id: "replacement" }, thinkingLevel: "medium" };
    await writeFile(configPath, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8");

    replacePiWebUiModelTiers(replacement, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ ...originalConfig, modelTiers: replacement });
  });
  it("reports an externally invalid model tier ladder without crashing or defaulting", async () => {
    const invalid = { economy: validModelTiers().economy };
    await writeFile(configPath, `${JSON.stringify({ modelTiers: invalid }, null, 2)}\n`, "utf8");

    const loaded = loadPiWebUiConfig(testOptions());

    expect(loaded.config.modelTiers).toBeUndefined();
    expect(loaded.modelTiersError).toContain("six canonical tiers");
  });

  it("retains an invalid external ladder when saving an unrelated config update", async () => {
    const invalid = { economy: validModelTiers().economy };
    await writeFile(configPath, `${JSON.stringify({ modelTiers: invalid, future: { enabled: true } }, null, 2)}\n`, "utf8");

    savePiWebUiConfig({ port: 9000 }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ modelTiers: invalid, future: { enabled: true }, port: 9000 });
  });

  it("persists explicit utility thinking levels while model-only bindings remain auto", () => {
    const utilityModels = {
      lightweight: { provider: "acme", id: "small", thinkingLevel: "low" },
      context: { provider: "acme", id: "large" },
    } satisfies UtilityModelSettings;

    savePiWebUiConfig({ utilityModels }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.utilityModels).toEqual(utilityModels);
  });

  it("replaces utility model settings without retaining removed slots or changing unrelated fields", async () => {
    const original = {
      future: { enabled: true },
      port: 9000,
      utilityModels: {
        lightweight: { provider: "acme", id: "small" },
        context: { provider: "acme", id: "large", thinkingLevel: "max" } satisfies UtilityModelSettings["context"],
      },
    };
    await writeFile(configPath, `${JSON.stringify(original, null, 2)}\n`, "utf8");

    replacePiWebUiUtilityModels({ context: original.utilityModels.context }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      future: { enabled: true },
      port: 9000,
      utilityModels: { context: { provider: "acme", id: "large", thinkingLevel: "max" } },
    });
  });

  it("reports malformed external utility model settings without blocking other valid config", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000, utilityModels: { lightweight: { provider: "acme" } } }, null, 2)}\n`, "utf8");

    const loaded = loadPiWebUiConfig(testOptions());

    expect(loaded.config).toMatchObject({ port: 9000 });
    expect(loaded.config.utilityModels).toBeUndefined();
    expect(loaded.utilityModelsError).toContain("utilityModels.lightweight.id");
  });

  it("reports invalid external utility thinking levels without blocking other valid config", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000, utilityModels: { lightweight: { provider: "acme", id: "small", thinkingLevel: "turbo" } } }, null, 2)}\n`, "utf8");

    const loaded = loadPiWebUiConfig(testOptions());

    expect(loaded.config).toMatchObject({ port: 9000 });
    expect(loaded.config.utilityModels).toBeUndefined();
    expect(loaded.utilityModelsError).toContain("utilityModels.lightweight.thinkingLevel");
  });

  it("retains malformed external utility model settings when saving an unrelated update", async () => {
    const utilityModels = { lightweight: { provider: "acme" } };
    await writeFile(configPath, `${JSON.stringify({ utilityModels, future: { enabled: true } }, null, 2)}\n`, "utf8");

    savePiWebUiConfig({ port: 9000 }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ utilityModels, future: { enabled: true }, port: 9000 });
  });

  it("persists and reads automatic session naming overrides", () => {
    const sessionNaming = { prompt: "用简体中文命名，格式为「动作｜对象」，不超过 12 个汉字。", maxLength: 12 };

    const saved = savePiWebUiConfig({ sessionNaming }, testOptions());

    expect(saved.config.sessionNaming).toEqual(sessionNaming);
    expect(loadPiWebUiConfig(testOptions()).config.sessionNaming).toEqual(sessionNaming);
  });

  it.each([
    {}, { prompt: "Use Chinese" }, { maxLength: 1 }, { maxLength: 60 },
    { maxLength: SESSION_NAMING_MAX_LENGTH_LIMIT },
    { prompt: "  Use Chinese  ", maxLength: 12 },
    { prompt: "x".repeat(SESSION_NAMING_PROMPT_MAX_LENGTH), maxLength: 120 },
    { prompt: "𠮷".repeat(1000) },
  ])("round-trips naming overrides %j", (input) => {
    const expected = parseSessionNamingConfig(input, configPath);
    savePiWebUiConfig({ port: 9000, sessionNaming: input }, testOptions());
    const loaded = loadPiWebUiConfig(testOptions());
    expect(loaded.config).toMatchObject({ port: 9000, sessionNaming: expected });
    expect(loaded.sessionNamingError).toBeUndefined();
  });

  it.each([
    null, [], "x", 1, true, { future: true }, { prompt: null },
    { prompt: 1 }, { prompt: true }, { prompt: [] }, { prompt: {} },
    { prompt: "" }, { prompt: " \n " }, { prompt: "x".repeat(2001) },
    { prompt: "𠮷".repeat(1001) }, { maxLength: null }, { maxLength: "12" },
    { maxLength: true }, { maxLength: [] }, { maxLength: {} },
    { maxLength: 0 }, { maxLength: -1 }, { maxLength: 1.5 },
    { maxLength: 121 }, { maxLength: NaN }, { maxLength: Infinity },
    { maxLength: -Infinity },
  ].map((value, index) => ({ value, index })))("rejects explicit invalid naming case $index before writing", async ({ value }) => {
    savePiWebUiConfig({ port: 8808 }, testOptions());
    const before = await readFile(configPath, "utf8");
    expect(() => parseSessionNamingConfig(value, configPath))
      .toThrow(`: ${configPath}`);
    const config: PiWebUiConfig = {};
    Object.assign(config, { sessionNaming: value });
    expect(() => savePiWebUiConfig(config, testOptions())).toThrow("sessionNaming");
    expect(await readFile(configPath, "utf8")).toBe(before);
  });

  it("omits undefined naming members in a fresh parsed object", () => {
    const input = { prompt: undefined, maxLength: undefined };
    const parsed = parseSessionNamingConfig(input, configPath);

    expect(parsed).toEqual({});
    expect(parsed).not.toBe(input);
    expect(parseSessionNamingConfig(input, configPath)).not.toBe(parsed);
  });

  it("rejects unknown naming keys before validating members", () => {
    expect(() => parseSessionNamingConfig({ future: true, prompt: 1 }, configPath))
      .toThrow(`PI WEBUI config sessionNaming contains unknown key "future": ${configPath}`);
  });

  it("clears malformed naming while preserving unrelated file values", async () => {
    const raw = { maxLength: "12", future: true };
    await writeFile(configPath, JSON.stringify({ port: 8808, future: { enabled: true }, sessionNaming: raw }));
    const malformed = loadPiWebUiConfig(testOptions());
    expect(malformed.config).not.toHaveProperty("sessionNaming");
    expect(malformed.sessionNamingError).toContain("sessionNaming");
    savePiWebUiConfig({ ...malformed.config, port: 9000 }, testOptions());
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      port: 9000, future: { enabled: true }, sessionNaming: raw,
    });
    savePiWebUiConfig({ ...loadPiWebUiConfig(testOptions()).config, sessionNaming: {} }, testOptions());
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      port: 9000, future: { enabled: true }, sessionNaming: {},
    });
    const loaded = loadPiWebUiConfig(testOptions());
    expect(loaded.config.sessionNaming).toEqual({});
    expect(loaded.sessionNamingError).toBeUndefined();
  });

  it.each([
    [{ prompt: 42 }, "sessionNaming.prompt must be a string"],
    [{ prompt: "   " }, "sessionNaming.prompt must not be empty"],
    [{ prompt: "x".repeat(2_001) }, "sessionNaming.prompt must be at most 2000 characters"],
    [{ maxLength: 0 }, "sessionNaming.maxLength must be an integer between 1 and 120"],
    [{ maxLength: 1.5 }, "sessionNaming.maxLength must be an integer between 1 and 120"],
    [{ maxLength: 121 }, "sessionNaming.maxLength must be an integer between 1 and 120"],
    [{ maxLength: "12" }, "sessionNaming.maxLength must be an integer between 1 and 120"],
    [{ future: true }, "sessionNaming contains unknown key"],
  ])("reports malformed session naming %j without blocking other config", async (sessionNaming, message) => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000, sessionNaming })}\n`, "utf8");

    const loaded = loadPiWebUiConfig(testOptions());

    expect(loaded.config).toMatchObject({ port: 9000 });
    expect(loaded.config.sessionNaming).toBeUndefined();
    expect(loaded.sessionNamingError).toContain(message);
  });

  it("rejects an invalid session naming value on an explicit save", () => {
    expect(() => savePiWebUiConfig({ sessionNaming: { maxLength: 0 } }, testOptions()))
      .toThrow("sessionNaming.maxLength");
  });

  it("retains a malformed external session naming subtree on an unrelated save", async () => {
    const sessionNaming = { maxLength: "12" };
    await writeFile(configPath, `${JSON.stringify({ sessionNaming, future: { enabled: true } })}\n`, "utf8");

    savePiWebUiConfig({ port: 9000 }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      sessionNaming,
      future: { enabled: true },
      port: 9000,
    });
  });

  it("retains session naming overrides while saving an unrelated update", async () => {
    const sessionNaming = { maxLength: 12 };
    await writeFile(configPath, `${JSON.stringify({ sessionNaming, future: { enabled: true } }, null, 2)}\n`, "utf8");

    savePiWebUiConfig({ port: 9000 }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      sessionNaming,
      future: { enabled: true },
      port: 9000,
    });
  });

  it("expresses utility slot clear requests and validation responses", () => {
    const update = {
      lightweight: null,
      context: { provider: "acme", id: "large" },
    } satisfies UtilityModelSettingsUpdate;
    const response = {
      contractVersion: 1,
      settings: { context: update.context },
      models: [{ model: { provider: "acme", id: "large" }, name: "Acme Large" }],
      slots: {
        lightweight: { valid: false, reason: "Not configured" },
        context: { valid: true },
      },
      valid: false,
    } satisfies UtilityModelSettingsResponse;

    expect(response).toMatchObject({
      settings: { context: { provider: "acme", id: "large" } },
      slots: { lightweight: { valid: false }, context: { valid: true } },
    });
  });

  it.each([
    ["unknown utility slot", { unsupported: { provider: "acme", id: "small" } }, 'contains unknown key "unsupported"'],
    ["unknown utility binding key", { lightweight: { provider: "acme", id: "small", extra: true } }, 'utilityModels.lightweight contains unknown key "extra"'],
    ["empty provider", { lightweight: { provider: "", id: "small" } }, "utilityModels.lightweight.provider must be a non-empty string"],
    ["empty id", { lightweight: { provider: "acme", id: "" } }, "utilityModels.lightweight.id must be a non-empty string"],
    ["auto thinking level", { lightweight: { provider: "acme", id: "small", thinkingLevel: "auto" } }, "utilityModels.lightweight.thinkingLevel must be one of off, minimal, low, medium, high, xhigh, or max"],
    ["unknown thinking level", { lightweight: { provider: "acme", id: "small", thinkingLevel: "turbo" } }, "utilityModels.lightweight.thinkingLevel must be one of off, minimal, low, medium, high, xhigh, or max"],
    ["empty thinking level", { lightweight: { provider: "acme", id: "small", thinkingLevel: "" } }, "utilityModels.lightweight.thinkingLevel must be one of off, minimal, low, medium, high, xhigh, or max"],
    ["non-string thinking level", { lightweight: { provider: "acme", id: "small", thinkingLevel: false } }, "utilityModels.lightweight.thinkingLevel must be one of off, minimal, low, medium, high, xhigh, or max"],
  ])("rejects %s", (_description, value, message) => {
    expect(() => parseUtilityModelsConfig(value, configPath)).toThrow(message);
  });

  it("persists and reads custom agent runtime settings", () => {
    savePiWebUiConfig({ agent: { command: "acme-agent", dir: "/opt/acme-agent/state" } }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.agent).toEqual({ command: "acme-agent", dir: "/opt/acme-agent/state" });
  });

  it("defaults to the Pi agent directory only for canonical Pi companion names", () => {
    for (const command of ["pi", "pi.cmd"]) {
      expect(effectiveAgentConfig({ HOME: join(tempDir, ".home") }, { agent: { command } })).toMatchObject({
        command,
        dir: join(tempDir, ".home", ".pi", "agent"),
        sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR", "PI_CODING_AGENT_SESSION_DIR"],
      });
    }
  });

  it("requires explicit state for alternate names and absolute Pi launchers", () => {
    const absolutePiCommand = join(tempDir, "bin", "pi");
    for (const command of ["acme-agent", absolutePiCommand]) {
      expect(() => effectiveAgentConfig({}, { agent: { command } })).toThrow(`PI WEBUI config agent.dir or PI_WEBUI_AGENT_DIR is required when agent.command is ${JSON.stringify(command)}`);
      expect(() => savePiWebUiConfig({ agent: { command } }, testOptions())).toThrow(`PI WEBUI config agent.dir or PI_WEBUI_AGENT_DIR is required when agent.command is ${JSON.stringify(command)}`);
    }
  });

  it("accepts safe bare executable names and host-absolute executable paths", () => {
    const absoluteCommand = join(tempDir, "bin", "acme-agent");
    const agentDir = join(tempDir, "state", "acme");

    expect(effectiveAgentConfig({}, { agent: { command: "acme-agent", dir: agentDir } })).toMatchObject({ command: "acme-agent", dir: agentDir });
    expect(effectiveAgentConfig({}, { agent: { command: absoluteCommand, dir: agentDir } })).toMatchObject({ command: absoluteCommand, dir: agentDir });
  });

  it.each(["./acme-agent", "bin/acme-agent", "../acme-agent", "node acme-agent.js", "acme-agent;other", "-acme-agent"])("rejects unsafe or workspace-relative agent command %j", (command) => {
    expect(() => savePiWebUiConfig({ agent: { command, dir: join(tempDir, "agent") } }, testOptions())).toThrow("safe bare executable name or host-absolute executable path");
  });

  it.skipIf(process.platform === "win32")("rejects foreign-platform absolute agent command and state paths", () => {
    expect(() => effectiveAgentConfig({}, { agent: { command: "C:\\tools\\acme-agent.exe", dir: join(tempDir, "agent") } })).toThrow("safe bare executable name or host-absolute executable path");
    expect(() => effectiveAgentConfig({}, { agent: { command: "acme-agent", dir: "C:\\profiles\\acme" } })).toThrow("agent.dir must be a host-absolute path");
  });

  it("rejects home expansion that would create a workspace-relative agent directory", () => {
    expect(() => effectiveAgentConfig({ HOME: "relative-home" })).toThrow("agent.dir must be a host-absolute path");
  });

  it("resolves explicit alternate agent command and state directory settings", () => {
    expect(effectiveAgentConfig({ HOME: join(tempDir, ".home") }, { agent: { command: "acme-agent", dir: "~/agent-profiles/acme" } })).toMatchObject({
      command: "acme-agent",
      dir: join(tempDir, ".home", "agent-profiles", "acme"),
      sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
    });
  });

  it("ignores empty agent environment overrides", () => {
    const env = {
      HOME: join(tempDir, ".home"),
      PI_WEBUI_AGENT_COMMAND: "",
      PI_WEBUI_AGENT_DIR: "",
      PI_WEBUI_AGENT_SESSION_DIR: "",
      PI_CODING_AGENT_DIR: "",
      PI_CODING_AGENT_SESSION_DIR: "",
    };

    expect(effectiveAgentConfig(env, { agent: { command: "acme-agent", dir: "~/agent-profiles/acme" } })).toMatchObject({
      command: "acme-agent",
      dir: join(tempDir, ".home", "agent-profiles", "acme"),
    });
    expect(hasAgentDirEnvOverride(env, "acme-agent")).toBe(false);
    expect(hasAgentSessionDirEnvOverride(env, "acme-agent")).toBe(false);
  });

  it("uses explicit PI WEBUI agent directory env precedence", () => {
    const env = {
      PI_WEBUI_AGENT_COMMAND: "acme-agent",
      PI_WEBUI_AGENT_DIR: join(tempDir, "web-env-agent"),
      PI_CODING_AGENT_DIR: join(tempDir, "pi-env-agent"),
    };
    expect(effectiveAgentConfig(env, { agent: { command: "pi", dir: join(tempDir, "config-agent") } })).toMatchObject({
      command: "acme-agent",
      dir: join(tempDir, "web-env-agent"),
    });
    expect(agentDirEnvSource(env)).toBe("pi-webui");
  });

  it("keeps legacy Pi env directory overrides scoped to the canonical Pi command", () => {
    const legacyDir = join(tempDir, "pi-env-agent");
    const alternateDir = join(tempDir, "alternate-agent");
    const env = { PI_CODING_AGENT_DIR: legacyDir };
    expect(effectiveAgentConfig(env, { agent: { dir: join(tempDir, "config-agent") } })).toMatchObject({ dir: legacyDir });
    expect(effectiveAgentConfig(env, { agent: { command: "acme-agent", dir: alternateDir } })).toMatchObject({ command: "acme-agent", dir: alternateDir });
    expect(agentDirEnvSource(env)).toBe("pi-compatibility");
    expect(hasAgentDirEnvOverride(env, "pi")).toBe(true);
    expect(hasAgentDirEnvOverride(env, "acme-agent")).toBe(false);

    for (const command of ["acme-agent", join(tempDir, "bin", "pi")]) {
      expect(() => effectiveAgentConfig(env, { agent: { command } }))
        .toThrow(`PI WEBUI config agent.dir or PI_WEBUI_AGENT_DIR is required when agent.command is ${JSON.stringify(command)}`);
    }
  });

  it("uses only explicit session directory env keys", () => {
    expect(agentSessionDirEnvKeys()).toEqual(["PI_WEBUI_AGENT_SESSION_DIR", "PI_CODING_AGENT_SESSION_DIR"]);
    expect(effectiveAgentConfig({ HOME: join(tempDir, ".home"), PI_WEBUI_AGENT_COMMAND: "acme-agent", PI_WEBUI_AGENT_DIR: join(tempDir, "agent") }).sessionDirEnvKeys).toEqual(["PI_WEBUI_AGENT_SESSION_DIR"]);
    expect(agentSessionDirEnvKeys(join(tempDir, "bin", "pi"))).toEqual(["PI_WEBUI_AGENT_SESSION_DIR"]);
  });

  it("rejects unknown nested agent keys instead of erasing them", async () => {
    const original = { agent: { command: "acme-agent", dir: join(tempDir, "agent"), futureSetting: true } };
    await writeFile(configPath, `${JSON.stringify(original, null, 2)}\n`, "utf8");

    expect(() => loadPiWebUiConfig(testOptions())).toThrow('PI WEBUI config agent contains unknown key "futureSetting"');
    expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow('PI WEBUI config agent contains unknown key "futureSetting"');
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual(original);
  });

  it("exposes the default upload folder in the effective config", () => {
    expect(effectivePiWebUiConfig(testOptions()).config.uploads).toEqual({ defaultFolder: DEFAULT_UPLOADS_FOLDER });
  });

  it("exposes the subsessions default in the effective config", () => {
    expect(effectivePiWebUiConfig(testOptions()).config.subsessions).toBe(true);
  });

  it("rejects upload defaults that are not workspace-relative", async () => {
    await writeFile(configPath, `${JSON.stringify({ uploads: { defaultFolder: "../outside" } }, null, 2)}\n`, "utf8");

    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config uploads.defaultFolder must not contain path traversal");
  });

  it("loads and saves host speech config and resolves effective TTS settings", async () => {
    await writeFile(configPath, `${JSON.stringify({
      tts: { voice: "en-US-Test", rate: 35 },
    })}\n`, "utf8");
    expect(loadPiWebUiConfig(testOptions()).config.tts).toEqual({
      voice: "en-US-Test",
      rate: 35,
    });
    expect(effectivePiWebUiConfig(testOptions()).config.tts).toEqual({
      voice: "en-US-Test",
      rate: 35,
    });

    // Omitted config resolves through effectivePiWebUiTtsConfig to rate 0
    await rm(configPath, { force: true });
    expect(loadPiWebUiConfig(testOptions()).config.tts).toBeUndefined();

    // An unrelated save preserves existing tts
    await writeFile(configPath, `${JSON.stringify({
      tts: { voice: "en-US-Test", rate: 35 },
    })}\n`, "utf8");
    savePiWebUiConfig({ port: 9000 }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.tts).toEqual({
      voice: "en-US-Test",
      rate: 35,
    });

    // Explicit empty object replaces prior object with {}
    savePiWebUiConfig({ tts: {} }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.tts).toEqual({});
  });

  it("rejects invalid tts configuration fields", async () => {
    await writeFile(configPath, `${JSON.stringify({ tts: { voice: "", rate: 0 } })}\n`, "utf8");
    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config tts.voice must be a non-empty string");

    await writeFile(configPath, `${JSON.stringify({ tts: { autoReadAssistantReplies: true } })}\n`, "utf8");
    expect(() => loadPiWebUiConfig(testOptions())).toThrow('PI WEBUI config tts contains unknown key "autoReadAssistantReplies"');

    await writeFile(configPath, `${JSON.stringify({ tts: { rate: 1.5 } })}\n`, "utf8");
    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config tts.rate must be an integer between -100 and 100");

    await writeFile(configPath, `${JSON.stringify({ tts: { rate: -101 } })}\n`, "utf8");
    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config tts.rate must be an integer between -100 and 100");

    await writeFile(configPath, `${JSON.stringify({ tts: { rate: 101 } })}\n`, "utf8");
    expect(() => loadPiWebUiConfig(testOptions())).toThrow("PI WEBUI config tts.rate must be an integer between -100 and 100");
  });
});

describe("speech input config persistence", () => {
  it("persists and loads canonical speech input settings", () => {
    savePiWebUiConfig({
      speechInput: {
        provider: "cloud",
        language: "en-us",
        cloud: {
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini-transcribe",
          apiKey: "$OPENAI_API_KEY",
        },
      },
    }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({
      provider: "cloud",
      language: "en-US",
      cloud: {
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini-transcribe",
        apiKey: "$OPENAI_API_KEY",
      },
    });
  });

  it("persists an explicit transcript polishing opt-out", () => {
    savePiWebUiConfig({ speechInput: { polishVoiceInput: false } }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({ polishVoiceInput: false });
  });

  it("omits absent provider, language, and cloud fields", () => {
    savePiWebUiConfig({ speechInput: {} }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({});

    savePiWebUiConfig({ speechInput: { provider: "browser" } }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({ provider: "browser" });

    savePiWebUiConfig({ speechInput: { cloud: { model: "gpt-4o-mini-transcribe" } } }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({ cloud: { model: "gpt-4o-mini-transcribe" } });
  });

  it("preserves a well-formed unknown language tag", () => {
    savePiWebUiConfig({ speechInput: { language: "qq-ZZ" } }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({ language: "qq-ZZ" });
  });

  it("canonicalizes language syntax and trims base URL and model", () => {
    savePiWebUiConfig({
      speechInput: {
        language: "en-us",
        cloud: { baseUrl: "  https://api.openai.com/v1  ", model: "  gpt-4o-mini-transcribe  " },
      },
    }, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({
      language: "en-US",
      cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" },
    });
  });

  it("persists the credential source byte-for-byte", () => {
    savePiWebUiConfig({ speechInput: { cloud: { apiKey: "  $OPENAI_API_KEY  " } } }, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config.speechInput).toEqual({ cloud: { apiKey: "  $OPENAI_API_KEY  " } });
  });

  it("preserves the raw speech subtree across an unrelated save", async () => {
    const speechInput = {
      provider: "cloud",
      language: "en-US",
      cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", apiKey: "$OPENAI_API_KEY" },
    };
    await writeFile(configPath, `${JSON.stringify({ port: 8808, speechInput }, null, 2)}\n`, "utf8");

    savePiWebUiConfig({ port: 9000 }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ port: 9000, speechInput });
  });

  it("replaces the raw speech subtree on an explicit speech save", async () => {
    await writeFile(configPath, `${JSON.stringify({ speechInput: { provider: "browser", cloud: { apiKey: "sk-old", baseUrl: "https://old.example.com" } } })}\n`, "utf8");

    savePiWebUiConfig({
      speechInput: {
        provider: "cloud",
        language: "en-US",
        cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", apiKey: "$OPENAI_API_KEY" },
      },
    }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      speechInput: {
        provider: "cloud",
        language: "en-US",
        cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", apiKey: "$OPENAI_API_KEY" },
      },
    });
  });

  it("clears only the credential source when a speech save omits cloud.apiKey", async () => {
    await writeFile(configPath, `${JSON.stringify({ speechInput: { provider: "cloud", language: "en-US", cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", apiKey: "$OPENAI_API_KEY" } } })}\n`, "utf8");

    savePiWebUiConfig({
      speechInput: { provider: "cloud", language: "en-US", cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" } },
    }, testOptions());

    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({
      speechInput: { provider: "cloud", language: "en-US", cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" } },
    });
  });

  it.each([
    ["an unknown root key", { provider: "cloud", future: true }, 'PI WEBUI config speechInput contains unknown key "future"'],
    ["an unknown cloud key", { cloud: { endpoint: "https://api.openai.com/v1" } }, 'PI WEBUI config speechInput.cloud contains unknown key "endpoint"'],
    ["a provider outside the allowlist", { provider: "local" }, "PI WEBUI config speechInput.provider must be one of auto, browser, or cloud"],
    ["a malformed language", { language: "not a tag" }, "PI WEBUI config speechInput.language must be a canonical BCP 47 language tag"],
    ["a non-string language", { language: 42 }, "PI WEBUI config speechInput.language must be a canonical BCP 47 language tag"],
    ["a non-boolean polishing preference", { polishVoiceInput: "false" }, "PI WEBUI config speechInput.polishVoiceInput must be a boolean"],
    ["a blank model", { cloud: { model: "   " } }, "PI WEBUI config speechInput.cloud.model must be a non-empty string"],
    ["a blank credential source", { cloud: { apiKey: "   " } }, "PI WEBUI config speechInput.cloud.apiKey must be a non-empty string"],
    ["an HTTP base URL", { cloud: { baseUrl: "http://api.openai.com/v1" } }, "PI WEBUI config speechInput.cloud.baseUrl must use HTTPS"],
    ["a base URL with credentials", { cloud: { baseUrl: "https://user:pass@api.openai.com/v1" } }, "PI WEBUI config speechInput.cloud.baseUrl must not contain credentials"],
    ["a base URL with a query string", { cloud: { baseUrl: "https://api.openai.com/v1?api-version=1" } }, "PI WEBUI config speechInput.cloud.baseUrl must not contain a query string"],
    ["a base URL with a fragment", { cloud: { baseUrl: "https://api.openai.com/v1#fragment" } }, "PI WEBUI config speechInput.cloud.baseUrl must not contain a fragment"],
    ["a malformed base URL", { cloud: { baseUrl: "not a url" } }, "PI WEBUI config speechInput.cloud.baseUrl must be a valid HTTPS URL"],
    ["a non-object speech subtree", "cloud", "PI WEBUI config speechInput must be an object"],
    ["a non-object cloud subtree", { cloud: "https://api.openai.com/v1" }, "PI WEBUI config speechInput.cloud must be an object"],
  ])("rejects %s", (_description, value, message) => {
    expect(() => parseSpeechInputConfig(value, configPath)).toThrow(message);
  });

  it("accepts exact character limits and rejects over-limit values", () => {
    const exactLanguage = "en-x-abc" + "x-abc".repeat(24);
    expect(exactLanguage.length).toBe(128);
    expect(parseSpeechInputConfig({ language: exactLanguage }, configPath)).toEqual({ language: exactLanguage });
    expect(() => parseSpeechInputConfig({ language: exactLanguage + "a" }, configPath)).toThrow("PI WEBUI config speechInput.language must be at most 128 characters");

    const exactBaseUrl = "https://" + "a".repeat(2040);
    expect(exactBaseUrl.length).toBe(2048);
    expect(parseSpeechInputConfig({ cloud: { baseUrl: exactBaseUrl } }, configPath).cloud?.baseUrl).toBe(exactBaseUrl);
    expect(() => parseSpeechInputConfig({ cloud: { baseUrl: exactBaseUrl + "a" } }, configPath)).toThrow("PI WEBUI config speechInput.cloud.baseUrl must be at most 2048 characters");

    const exactModel = "a".repeat(256);
    expect(parseSpeechInputConfig({ cloud: { model: exactModel } }, configPath).cloud?.model).toBe(exactModel);
    expect(() => parseSpeechInputConfig({ cloud: { model: exactModel + "a" } }, configPath)).toThrow("PI WEBUI config speechInput.cloud.model must be at most 256 characters");
  });

  it("accepts exact UTF-8 credential bytes and rejects over-limit sources", () => {
    const exactSource = "🚀".repeat(2048);
    expect(Buffer.byteLength(exactSource, "utf8")).toBe(8192);
    expect(parseSpeechInputConfig({ cloud: { apiKey: exactSource } }, configPath).cloud?.apiKey).toBe(exactSource);
    expect(() => parseSpeechInputConfig({ cloud: { apiKey: "🚀".repeat(2049) } }, configPath)).toThrow("PI WEBUI config speechInput.cloud.apiKey must be at most 8 KiB of UTF-8 text");
  });
});

describe("PI WEBUI config atomic file operations", () => {
  it("leaves no temp file behind after a successful write", () => {
    savePiWebUiConfig({ port: 9000 }, testOptions());
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it("reports publication attempt before rename and persistence immediately after it", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    const events: string[] = [];
    const options: SavePiWebUiConfigOptions = {
      env: { PI_WEBUI_CONFIG: configPath },
      fileOperations: testFileOperations({
        rename: (from, to) => {
          events.push("rename");
          renameSync(from, to);
        },
      }),
      onPublicationAttempt: () => {
        events.push("publication-attempt");
      },
      onPersisted: () => {
        events.push("persisted");
      },
    };

    savePiWebUiConfig({ port: 9001 }, options);

    expect(events).toEqual(["publication-attempt", "rename", "persisted"]);
  });

  it("reports persistence before its internal reload can fail", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    const events: string[] = [];
    const options: SavePiWebUiConfigOptions = {
      env: { PI_WEBUI_CONFIG: configPath },
      fileOperations: testFileOperations({
        rename: (from, to) => {
          renameSync(from, to);
          events.push("rename");
          writeFileSync(to, "{", "utf8");
        },
      }),
      onPersisted: () => {
        events.push("persisted");
      },
    };

    expect(() => savePiWebUiConfig({ port: 9001 }, options)).toThrow();
    expect(events).toEqual(["rename", "persisted"]);
  });

  it("does not invoke lifecycle hooks when a pre-rename write fails", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    const events: string[] = [];
    const options: SavePiWebUiConfigOptions = {
      env: { PI_WEBUI_CONFIG: configPath },
      fileOperations: testFileOperations({
        writeExclusive: () => {
          throw new Error("injected write failure");
        },
      }),
      onPublicationAttempt: () => {
        events.push("publication-attempt");
      },
      onPersisted: () => {
        events.push("persisted");
      },
    };

    expect(() => savePiWebUiConfig({ port: 9001 }, options)).toThrow("injected write failure");
    expect(events).toEqual([]);
  });

  it("reports publication attempt but not persistence when final rename throws", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    const events: string[] = [];
    const options: SavePiWebUiConfigOptions = {
      env: { PI_WEBUI_CONFIG: configPath },
      fileOperations: testFileOperations({
        rename: () => {
          throw new Error("injected rename failure");
        },
      }),
      onPublicationAttempt: () => {
        events.push("publication-attempt");
      },
      onPersisted: () => {
        events.push("persisted");
      },
    };

    expect(() => savePiWebUiConfig({ port: 9001 }, options)).toThrow("injected rename failure");
    expect(events).toEqual(["publication-attempt"]);
  });

  it("does not let lifecycle callbacks interrupt persistence", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");

    const saved = savePiWebUiConfig({ port: 9001 }, {
      env: { PI_WEBUI_CONFIG: configPath },
      onPublicationAttempt: () => {
        throw new Error("callback failure");
      },
      onPersisted: () => {
        throw new Error("callback failure");
      },
    });

    expect(saved.config.port).toBe(9001);
  });

  it("preserves an existing configured symlink while updating its physical target", async () => {
    const physicalDir = join(tempDir, "physical");
    mkdirSync(physicalDir);
    const physicalPath = join(physicalDir, "config.json");
    await writeFile(physicalPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    symlinkSync(physicalPath, configPath);

    savePiWebUiConfig({ port: 9001 }, testOptions());

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(configPath)).toBe(physicalPath);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ port: 9001 });
    expect(ownedTempFiles(physicalDir)).toEqual([]);
  });

  it("writes through a relative dangling symlink without replacing the link", async () => {
    const targetDir = join(tempDir, "actual");
    mkdirSync(targetDir);
    symlinkSync(join("actual", "config.json"), configPath);

    savePiWebUiConfig({ port: 9002 }, testOptions());

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(join(targetDir, "config.json"), "utf8"))).toEqual({ port: 9002 });
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ port: 9002 });
    expect(ownedTempFiles(targetDir)).toEqual([]);
  });

  it("rejects symlink cycles without artifacts", () => {
    symlinkSync("b.json", join(tempDir, "a.json"));
    symlinkSync("a.json", join(tempDir, "b.json"));
    configPath = join(tempDir, "a.json");

    expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow("symbolic-link cycle");
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it("rejects directory config targets without artifacts", () => {
    configPath = join(tempDir, "config-dir");
    mkdirSync(configPath);

    expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow("PI WEBUI config path must resolve to a file");
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it("rejects a non-regular existing config path on load before reading it", () => {
    // The loader must validate the terminal type before any synchronous read:
    // a directory would throw a platform-dependent EISDIR, while a FIFO could
    // block the process (including while a coordinator transaction is held).
    const dirPath = join(tempDir, "config-dir");
    mkdirSync(dirPath);

    expect(() => loadPiWebUiConfig({ env: { PI_WEBUI_CONFIG: dirPath } })).toThrow("PI WEBUI config path must resolve to a file");
  });

  it.skipIf(process.platform === "win32")("rejects a character-device config target without artifacts", () => {
    // A char device is a nonregular terminal: reading it as JSON would never
    // block, but it must still be rejected before any write occurs.
    configPath = "/dev/null";

    expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow("PI WEBUI config path must resolve to a file");
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("rejects a Unix socket config target without artifacts", async () => {
    const socketPath = join(tempDir, "config.sock");
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    try {
      configPath = socketPath;

      expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow("PI WEBUI config path must resolve to a file");
      expect(ownedTempFiles(tempDir)).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });

  it.skipIf(process.platform === "win32")("rejects a special-file target reached through a configured symlink", () => {
    symlinkSync("/dev/null", configPath);

    expect(() => savePiWebUiConfig({ port: 9000 }, testOptions())).toThrow("PI WEBUI config path must resolve to a file");
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it.each([
    ["resolve", { resolveWriteTarget: () => { throw new Error("injected resolve failure"); } }],
    ["write", { writeExclusive: () => { throw new Error("injected write failure"); } }],
    ["setMode", { setMode: () => { throw new Error("injected setMode failure"); } }],
    ["rename", { rename: () => { throw new Error("injected rename failure"); } }],
  ] as const)("leaves the prior target byte-identical and no temp after an injected %s failure", async (_failure, overrides) => {
    const original = `${JSON.stringify({ port: 9000, future: { enabled: true } }, null, 2)}\n`;
    await writeFile(configPath, original, "utf8");

    expect(() => savePiWebUiConfig({ port: 9001 }, fileOperationsTestOptions(overrides))).toThrow("injected");

    expect(await readFile(configPath, "utf8")).toBe(original);
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it("removes only its own temp when the injected writer fails midway", async () => {
    const original = `${JSON.stringify({ port: 9000 }, null, 2)}\n`;
    await writeFile(configPath, original, "utf8");
    const created: string[] = [];

    const operations = testFileOperations({
      writeExclusive: (path, contents, mode) => {
        created.push(path);
        writeFileSync(path, contents, { encoding: "utf8", flag: "wx", mode });
        throw new Error("injected post-write failure");
      },
    });

    expect(() => savePiWebUiConfig({ port: 9001 }, fileOperationsTestOptions(operations))).toThrow("injected post-write failure");

    expect(await readFile(configPath, "utf8")).toBe(original);
    expect(created).toHaveLength(1);
    const createdTemp = created[0] ?? "";
    expect(existsAt(createdTemp)).toBe(false);
    expect(ownedTempFiles(tempDir)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("uses restrictive mode 0600 for credential configs", () => {
    savePiWebUiConfig({ speechInput: { cloud: { apiKey: "sk-secret" } } }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("tightens an existing permissive target when a credential is added", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    chmodSync(configPath, 0o644);
    savePiWebUiConfig({ speechInput: { cloud: { apiKey: "sk-secret" } } }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);

    chmodSync(configPath, 0o755);
    savePiWebUiConfig({ speechInput: { cloud: { apiKey: "sk-other" } } }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("preserves mode 0600 after clearing the credential and later writes", () => {
    savePiWebUiConfig({ speechInput: { cloud: { apiKey: "sk-secret" } } }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);

    savePiWebUiConfig({ speechInput: { cloud: {} } }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);

    savePiWebUiConfig({ port: 9000 }, testOptions());
    expect(fileMode(configPath)).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("preserves an existing credential-free mode without unrelated tightening", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 9000 })}\n`, "utf8");
    chmodSync(configPath, 0o644);

    savePiWebUiConfig({ port: 9001 }, testOptions());

    expect(fileMode(configPath)).toBe(0o644);
  });

  it.skipIf(process.platform === "win32")("uses the umask-derived default mode for a new credential-free config", () => {
    savePiWebUiConfig({ port: 9000 }, testOptions());
    expect(fileMode(configPath)).toBe(defaultFileMode());
  });
});

describe("PI WEBUI default port", () => {
  it("uses port 8808 in generated configuration examples", () => {
    expect(JSON.parse(examplePiWebUiConfig())).toMatchObject({ host: "127.0.0.1", port: 8808 });
  });
});

describe("maxUploadBytes", () => {
  it("defaults when nothing is configured", () => {
    expect(maxUploadBytes({}, {})).toBe(DEFAULT_MAX_UPLOAD_BYTES);
  });

  it("prefers the env override over config", () => {
    expect(maxUploadBytes({ PI_WEBUI_MAX_UPLOAD_BYTES: "2048" }, { maxUploadBytes: 99 })).toBe(2048);
  });

  it("falls back to config when env is unset or invalid", () => {
    expect(maxUploadBytes({ PI_WEBUI_MAX_UPLOAD_BYTES: "not-a-number" }, { maxUploadBytes: 555 })).toBe(555);
  });
});

describe("spawnSessionsEnabled", () => {
  it("is on by default when nothing is configured", () => {
    expect(spawnSessionsEnabled({}, {})).toBe(true);
  });

  it("honors an explicit config opt-out", () => {
    expect(spawnSessionsEnabled({}, { spawnSessions: false })).toBe(false);
  });

  it("lets the env var override the config in both directions", () => {
    expect(spawnSessionsEnabled({ PI_WEBUI_SPAWN_SESSIONS: "0" }, { spawnSessions: true })).toBe(false);
    expect(spawnSessionsEnabled({ PI_WEBUI_SPAWN_SESSIONS: "1" }, { spawnSessions: false })).toBe(true);
  });
});

describe("subsessionsEnabled", () => {
  it("is on by default when nothing is configured", () => {
    expect(subsessionsEnabled({}, {})).toBe(true);
  });

  it("honors an explicit config opt-in", () => {
    expect(subsessionsEnabled({}, { subsessions: true })).toBe(true);
  });

  it("honors an explicit config opt-out", () => {
    expect(subsessionsEnabled({}, { subsessions: false })).toBe(false);
  });

  it("lets the env var override the config in both directions", () => {
    expect(subsessionsEnabled({ PI_WEBUI_SUBSESSIONS: "1" }, { subsessions: false })).toBe(true);
    expect(subsessionsEnabled({ PI_WEBUI_SUBSESSIONS: "0" }, { subsessions: true })).toBe(false);
  });
});

function validModelTiers(): ModelTierLadder {
  return {
    economy: { model: { provider: "acme", id: "economy" }, thinkingLevel: "off" },
    fast: { model: { provider: "acme", id: "fast" }, thinkingLevel: "low" },
    standard: { model: { provider: "acme", id: "standard" }, thinkingLevel: "medium" },
    advanced: { model: { provider: "acme", id: "advanced" }, thinkingLevel: "high" },
    capable: { model: { provider: "acme", id: "capable" }, thinkingLevel: "xhigh" },
    frontier: { model: { provider: "acme", id: "frontier" }, thinkingLevel: "max" },
  };
}

function testOptions(): { env: NodeJS.ProcessEnv } {
  return { env: { PI_WEBUI_CONFIG: configPath } };
}

function fileOperationsTestOptions(overrides: Partial<PiWebUiConfigFileOperations>): { env: NodeJS.ProcessEnv; fileOperations: PiWebUiConfigFileOperations } {
  return { env: { PI_WEBUI_CONFIG: configPath }, fileOperations: testFileOperations(overrides) };
}

function testFileOperations(overrides: Partial<PiWebUiConfigFileOperations>): PiWebUiConfigFileOperations {
  const base: PiWebUiConfigFileOperations = {
    resolveWriteTarget: (path) => ({ path: realpathSync(path), mode: statSync(path).mode & 0o777 }),
    writeExclusive: (path, contents, mode) => {
      writeFileSync(path, contents, { encoding: "utf8", flag: "wx", mode });
    },
    setMode: (path, mode) => {
      chmodSync(path, mode);
    },
    rename: (from, to) => {
      renameSync(from, to);
    },
    remove: (path) => {
      rmSync(path, { force: true });
    },
  };
  return { ...base, ...overrides };
}

/** Mode a plain 0o666 write would produce under the current process umask. */
function defaultFileMode(): number {
  const probe = join(tempDir, "mode-probe");
  writeFileSync(probe, "", { mode: 0o666 });
  const mode = statSync(probe).mode & 0o777;
  rmSync(probe, { force: true });
  return mode;
}

function ownedTempFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith(".") && name.endsWith(".tmp")).sort();
}

function existsAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function fileMode(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("PI WEBUI sessiond config", () => {
  it("accepts and normalizes the sessiond subtree", async () => {
    await writeFile(configPath, `${JSON.stringify({ sessiond: { host: "  0.0.0.0  ", port: "8810", url: "  http://127.0.0.1:8810  " } }, null, 2)}\n`, "utf8");

    expect(loadPiWebUiConfig(testOptions()).config.sessiond).toEqual({ host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" });
  });

  it("omits empty-after-trim sessiond strings", async () => {
    await writeFile(configPath, `${JSON.stringify({ sessiond: { host: "   ", url: "", port: 8810 } }, null, 2)}\n`, "utf8");
    const parsed = loadPiWebUiConfig(testOptions()).config.sessiond;

    await writeFile(configPath, `${JSON.stringify({ sessiond: { port: 8810 } }, null, 2)}\n`, "utf8");

    expect(parsed).toEqual({ port: 8810 });
    expect(parsed).toEqual(loadPiWebUiConfig(testOptions()).config.sessiond);
  });

  it("rejects malformed sessiond shapes with the pinned messages", async () => {
    const cases: readonly { value: unknown; message: string }[] = [
      { value: [], message: "PI WEBUI config sessiond must be an object" },
      { value: "x", message: "PI WEBUI config sessiond must be an object" },
      { value: { host: 1 }, message: "PI WEBUI config sessiond.host must be a string" },
      { value: { url: 1 }, message: "PI WEBUI config sessiond.url must be a string" },
      { value: { port: "abc" }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { port: "" }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { port: "   " }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { port: 0 }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { port: 65536 }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { port: 8810.5 }, message: "PI WEBUI config sessiond.port must be an integer from 1 to 65535" },
      { value: { tls: true }, message: 'PI WEBUI config sessiond contains unknown key "tls"' },
    ];
    for (const testCase of cases) {
      await writeFile(configPath, `${JSON.stringify({ sessiond: testCase.value }, null, 2)}\n`, "utf8");
      expect(() => loadPiWebUiConfig(testOptions())).toThrow(`${testCase.message}: ${configPath}`);
    }
  });

  it("does not apply URL-form validation at load time", async () => {
    for (const url of ["127.0.0.1:8810", "ftp://host"]) {
      await writeFile(configPath, `${JSON.stringify({ sessiond: { url } }, null, 2)}\n`, "utf8");
      expect(loadPiWebUiConfig(testOptions()).config.sessiond).toEqual({ url });
    }
  });

  it("round-trips sessiond through savePiWebUiConfig", async () => {
    const sessiond = { host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" };
    const saved = savePiWebUiConfig({ sessiond }, testOptions());

    expect(saved.config.sessiond).toEqual(sessiond);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toMatchObject({ sessiond });
  });

  it("preserves sessiond when an unrelated save runs", async () => {
    const sessiond = { host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" };
    await writeFile(configPath, `${JSON.stringify({ future: true, sessiond }, null, 2)}\n`, "utf8");

    const saved = savePiWebUiConfig({ spawnSessions: true }, testOptions());

    expect(saved.config.sessiond).toEqual(sessiond);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toMatchObject({ sessiond });
    expect(saved.config.spawnSessions).toBe(true);
  });

  it("keeps an absent sessiond absent", async () => {
    await writeFile(configPath, `${JSON.stringify({ port: 8808 }, null, 2)}\n`, "utf8");

    expect(loadPiWebUiConfig(testOptions()).config.sessiond).toBeUndefined();
  });
});

describe("PI WEBUI sessiond effective config", () => {
  it("layers only the url environment override over the file", async () => {
    await writeFile(configPath, `${JSON.stringify({ sessiond: { host: "0.0.0.0", port: 8810 } }, null, 2)}\n`, "utf8");
    const options = { env: { PI_WEBUI_CONFIG: configPath, PI_WEBUI_SESSIOND_URL: " http://127.0.0.1:8810 " } };

    expect(effectivePiWebUiConfig(options).config.sessiond).toEqual({ host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" });
  });

  it("treats a blank url environment value as absent", async () => {
    await writeFile(configPath, `${JSON.stringify({ sessiond: { host: "0.0.0.0", port: 8810 } }, null, 2)}\n`, "utf8");
    for (const value of ["   ", ""]) {
      expect(effectivePiWebUiConfig({ env: { PI_WEBUI_CONFIG: configPath, PI_WEBUI_SESSIOND_URL: value } }).config.sessiond).toEqual({ host: "0.0.0.0", port: 8810 });
    }
  });

  it("does not layer the bind environment into the effective config", async () => {
    await writeFile(configPath, `${JSON.stringify({ sessiond: { host: "0.0.0.0", port: 8810 } }, null, 2)}\n`, "utf8");
    const options = { env: { PI_WEBUI_CONFIG: configPath, PI_WEBUI_SESSIOND_HOST: "1.2.3.4", PI_WEBUI_SESSIOND_PORT: "9999" } };

    expect(effectivePiWebUiConfig(options).config.sessiond).toEqual({ host: "0.0.0.0", port: 8810 });
  });
});

describe("PI WEBUI utility model Context sentinel", () => {
  it("accepts the sentinel, persists it, and reloads it without an error", async () => {
    const saved = replacePiWebUiUtilityModels({ context: UTILITY_MODEL_SESSION_ONLY }, testOptions());

    expect(saved.config.utilityModels).toEqual({ context: "session" });
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ utilityModels: { context: "session" } });

    const reloaded = loadPiWebUiConfig(testOptions());
    expect(reloaded.config.utilityModels).toEqual({ context: "session" });
    expect(reloaded.utilityModelsError).toBeUndefined();
  });

  it("preserves the sentinel beside a lightweight binding", () => {
    const utilityModels = {
      lightweight: { provider: "acme", id: "small", thinkingLevel: "low" },
      context: UTILITY_MODEL_SESSION_ONLY,
    } satisfies UtilityModelSettings;

    replacePiWebUiUtilityModels(utilityModels, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config.utilityModels).toEqual(utilityModels);
  });

  it("rejects the sentinel for lightweight", () => {
    expect(() => parseUtilityModelsConfig({ lightweight: UTILITY_MODEL_SESSION_ONLY }, configPath))
      .toThrow(/utilityModels\.lightweight must be an object/u);
  });

  it("rejects every other Context string", () => {
    for (const context of ["lightweight", "Session", ""]) {
      expect(() => parseUtilityModelsConfig({ context }, configPath))
        .toThrow(/utilityModels\.context must be an object/u);
    }
  });

  it("reports a malformed Context subtree without failing the load", async () => {
    await writeFile(configPath, `${JSON.stringify({ utilityModels: { context: "active" } }, null, 2)}\n`, "utf8");

    const loaded = loadPiWebUiConfig(testOptions());

    expect(loaded.config.utilityModels).toBeUndefined();
    expect(loaded.utilityModelsError).toContain("utilityModels.context");
  });
});

describe("PI WEBUI allowedOrigins config", () => {
  it("round-trips normalized allowedOrigins and preserves unrelated keys", async () => {
    await writeFile(configPath, JSON.stringify({ future: { enabled: true }, port: 9000 }));
    const input = { port: 9000, allowedOrigins: ["HTTPS://PI.EXAMPLE:443/", "https://pi.example", "http://pi.example:8080/"] };

    savePiWebUiConfig(input, testOptions());

    expect(loadPiWebUiConfig(testOptions()).config).toEqual({ port: 9000, allowedOrigins: ["https://pi.example", "http://pi.example:8080"] });
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual({ future: { enabled: true }, port: 9000, allowedOrigins: ["https://pi.example", "http://pi.example:8080"] });
  });

  it("keeps absent and explicit empty allowedOrigins distinct in stored config", async () => {
    savePiWebUiConfig({}, testOptions());
    expect(loadPiWebUiConfig(testOptions()).config).not.toHaveProperty("allowedOrigins");

    savePiWebUiConfig({ allowedOrigins: [] }, testOptions());
    expect(JSON.parse(await readFile(configPath, "utf8"))).toHaveProperty("allowedOrigins", []);

    savePiWebUiConfig({}, testOptions());
    expect(JSON.parse(await readFile(configPath, "utf8"))).not.toHaveProperty("allowedOrigins");
  });

  it.each(["https://%2A.example", "https://a%2Cb.example", "https://＊.example", "https://a，b.example"])(
    "rejects a save containing %s without changing the existing config file bytes",
    async (allowedOrigin) => {
      savePiWebUiConfig({ port: 8808, allowedOrigins: ["https://pi.example"] }, testOptions());
      const original = await readFile(configPath);
      const message = `PI WEBUI config allowedOrigins must be an array of absolute http/https origins without credentials, paths, queries, or fragments: ${configPath}`;

      expect(() => savePiWebUiConfig({ port: 9000, allowedOrigins: [allowedOrigin] }, testOptions())).toThrow(message);

      expect(await readFile(configPath)).toEqual(original);
      expect(loadPiWebUiConfig(testOptions()).config).toEqual({ port: 8808, allowedOrigins: ["https://pi.example"] });
    },
  );

  const invalidOriginConfigs: unknown[] = [null, true, 7, {}, "https://host", [1], ["https://host", false],
    ...["null", "", "*", "/relative", "//host", "ftp://host", "https://u:p@host", "https://@host", "https://host/a", "https://host/a/..", "https://host//", "https://host?", "https://host?q=1", "https://host#", "https://host#p", "https://host\\", "https://ho st", "https://ho\tst", "https://a,https://b", "http://host:99999"].map((s) => [s])];

  it.each(invalidOriginConfigs.map((value, index) => ({ value, index })))("rejects invalid allowedOrigins config value $index without weakening the field", async ({ value }) => {
    const message = `PI WEBUI config allowedOrigins must be an array of absolute http/https origins without credentials, paths, queries, or fragments: ${configPath}`;
    await writeFile(configPath, JSON.stringify({ allowedOrigins: value }));

    expect(() => loadPiWebUiConfig(testOptions())).toThrow(message);
    expect(() => parseAllowedOriginsConfig(value, configPath)).toThrow(message);
    // Exercise save validation with deliberately untyped input without lying about the production type.
    const config: PiWebUiConfig = {};
    Object.assign(config, { allowedOrigins: value });
    expect(() => savePiWebUiConfig(config, testOptions())).toThrow(message);
  });

  it("ignores an apparent allowedOrigins environment override", () => {
    savePiWebUiConfig({ allowedOrigins: ["https://pi.example"] }, testOptions());
    const options = { ...testOptions(), env: { ...testOptions().env, PI_WEBUI_ALLOWED_ORIGINS: "https://attacker.example" } };

    expect(effectivePiWebUiConfig(options).config.allowedOrigins).toEqual(["https://pi.example"]);

    savePiWebUiConfig({}, testOptions());
    expect(effectivePiWebUiConfig(options).config).not.toHaveProperty("allowedOrigins");
  });
});
