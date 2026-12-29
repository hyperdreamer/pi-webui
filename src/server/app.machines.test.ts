import { describe, expect, it, vi } from "vitest";
import type { MachineClient } from "./machines/machineClient.js";
import { PI_WEBUI_CAPABILITIES } from "../shared/capabilities.js";
import type { Machine, PiWebUiConfigResponse, PiWebUiConfigValues } from "../shared/apiTypes.js";
import { effectiveMachineRequestTimeoutMs } from "../shared/machineRequestTimeout.js";
import { appTestContext, configFromMachineConfigWriteBody, fakeRemoteClient, fullPiWebUiConfig, piWebUiConfigResponse, registerAppTestHooks, selectedMachinePiWebUiConfig } from "./app.testSupport.js";

registerAppTestHooks();

// `expect.any` is typed `any` by vitest; the matcher is asserted at the assertion site.
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const REPLY_OWNED_SIGNAL = expect.objectContaining({ signal: expect.any(AbortSignal) });

describe("buildApp machine routes", () => {
  it("lists synthesized local machine through the HTTP contract", async () => {
    const response = await appTestContext.app.inject({ method: "GET", url: "/api/machines" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ machines: [{ id: "local", name: "Local", kind: "local", createdAt: "1970-01-01T00:00:00.000Z", updatedAt: "1970-01-01T00:00:00.000Z" }] });
  });

  it("adds remote machines without exposing tokens", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/", token: "secret" } });

    expect(addResponse.statusCode).toBe(200);
    expect(addResponse.json()).toMatchObject({ name: "Remote", kind: "remote", baseUrl: "https://remote.example.test" });
    expect(addResponse.json()).not.toHaveProperty("token");
  });

  it("validates and persists requestTimeoutMs through machine creation", async () => {
    const addResponse = await appTestContext.app.inject({
      method: "POST",
      url: "/api/machines",
      payload: { name: "Remote", baseUrl: "https://remote.example.test/", requestTimeoutMs: 90_000 },
    });

    expect(addResponse.statusCode).toBe(200);
    const machine = addResponse.json<Machine>();
    expect(machine.requestTimeoutMs).toBe(90_000);
    expect(effectiveMachineRequestTimeoutMs(machine)).toBe(90_000);

    const invalidResponse = await appTestContext.app.inject({
      method: "POST",
      url: "/api/machines",
      payload: { name: "Invalid", baseUrl: "https://invalid.example.test/", requestTimeoutMs: 180_001 },
    });

    expect(invalidResponse.statusCode).toBe(400);
    expect(invalidResponse.json()).toEqual({
      error: "requestTimeoutMs must be an integer between 5000 and 180000 milliseconds",
    });

    const listResponse = await appTestContext.app.inject({ method: "GET", url: "/api/machines" });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json()).toEqual({ machines: [expect.objectContaining({ id: "local" }), machine] });
  });

  it("reports machine health for local and remote machines", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const requestJson: MachineClient["requestJson"] = () => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: {
        packageName: "@hyperdreamer/pi-webui",
        generatedAt: "2026-05-25T00:00:00.000Z",
        components: {
          web: { component: "web", label: "Remote Web", stale: false, available: true },
          sessiond: { component: "sessiond", label: "Remote Sessiond", stale: false, available: true },
        },
        release: { packageName: "@hyperdreamer/pi-webui", updateAvailable: false },
        commands: { update: "", restart: "", restartSystemd: "", restartDev: "" },
        messages: [],
      },
    });
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const localHealth = await appTestContext.app.inject({ method: "GET", url: "/api/machines/local/health" });
    const remoteHealth = await appTestContext.app.inject({ method: "GET", url: `/api/machines/${remote.id}/health` });

    expect(localHealth.statusCode).toBe(200);
    expect(localHealth.json()).toMatchObject({ machineId: "local", ok: true, status: "online" });
    expect(remoteHealth.statusCode).toBe(200);
    expect(remoteHealth.json()).toMatchObject({ machineId: remote.id, ok: true, status: "online" });
  });

  it("reports effective machine runtime capabilities for remote machines", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: {
        packageName: "@hyperdreamer/pi-webui",
        generatedAt: "2026-05-25T00:00:00.000Z",
        components: {
          web: { component: "web", label: "Remote Web", runtimeVersion: "1.0.0", available: true, capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived, PI_WEBUI_CAPABILITIES.piPackagesManage, PI_WEBUI_CAPABILITIES.agentProfileConfig, PI_WEBUI_CAPABILITIES.sessionNamingSettings, "future.capability"] },
          sessiond: {
            component: "sessiond",
            label: "Remote Sessiond",
            runtimeVersion: "1.0.0",
            available: true,
            capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived],
            activeAgentProfile: {
              schemaVersion: 1,
              revision: `sha256:${"a".repeat(64)}`,
              command: "remote-agent",
              dir: "/srv/remote-agent",
              sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
            },
          },
        },
        capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived, PI_WEBUI_CAPABILITIES.piPackagesManage, PI_WEBUI_CAPABILITIES.agentProfileConfig, PI_WEBUI_CAPABILITIES.sessionNamingSettings, "future.capability"],
      },
    }));
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const runtime = await appTestContext.app.inject({ method: "GET", url: `/api/machines/${remote.id}/runtime` });
    const refreshedRuntime = await appTestContext.app.inject({ method: "GET", url: `/api/machines/${remote.id}/runtime?refresh=1` });

    expect(runtime.statusCode).toBe(200);
    expect(refreshedRuntime.statusCode).toBe(200);
    expect(runtime.json()).toMatchObject({
      machineId: remote.id,
      ok: true,
      capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived, PI_WEBUI_CAPABILITIES.piPackagesManage, PI_WEBUI_CAPABILITIES.agentProfileConfig, PI_WEBUI_CAPABILITIES.sessionNamingSettings],
      components: {
        sessiond: {
          capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived],
          activeAgentProfile: { command: "remote-agent", dir: "/srv/remote-agent" },
        },
      },
    });
    expect(requestJson).toHaveBeenCalledTimes(2);
    expect(requestJson).toHaveBeenCalledWith("GET", "/api/pi-webui/runtime", undefined, { timeoutMs: 3000 });
  });

  it("filters remote selected-machine config reads to machine-safe keys", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const selectedConfig: PiWebUiConfigValues = { ...fullPiWebUiConfig(), sessionNaming: { prompt: "Use Chinese", maxLength: 20 } };
    const expectedSelectedConfig: PiWebUiConfigValues = { ...selectedMachinePiWebUiConfig(), sessionNaming: { prompt: "Use Chinese", maxLength: 20 } };
    const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json", "set-cookie": "secret=1" },
      body: piWebUiConfigResponse(selectedConfig),
    }));
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({ method: "GET", url: `/api/machines/${remote.id}/config` });

    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toBeUndefined();
    const selectedResponse = response.json<PiWebUiConfigResponse>();
    expect(selectedResponse.config.sessionNaming).toEqual({ prompt: "Use Chinese", maxLength: 20 });
    expect(selectedResponse.config).not.toHaveProperty("host");
    expect(selectedResponse.config).not.toHaveProperty("port");
    expect(selectedResponse.config).not.toHaveProperty("shortcuts");
    expect(selectedResponse).toEqual({
      ...piWebUiConfigResponse(fullPiWebUiConfig()),
      config: expectedSelectedConfig,
      effectiveConfig: expectedSelectedConfig,
    });
    expect(requestJson).toHaveBeenCalledWith("GET", "/api/machines/local/config", undefined, REPLY_OWNED_SIGNAL);
  });

  it.each([{}, { prompt: "Use Chinese" }, { maxLength: 12 }, { prompt: "Use Chinese", maxLength: 12 }])("routes naming to the selected remote without writing gateway config %j", async (sessionNaming) => {
    const add = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = add.json<{ id: string }>();
    const before = await appTestContext.app.inject({ method: "GET", url: "/api/config" });
    const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
      statusCode: 200,
      headers: {},
      body: piWebUiConfigResponse({ sessionNaming }),
    }));
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({ method: "PUT", url: `/api/machines/${remote.id}/config`, payload: { config: { sessionNaming } } });

    expect(response.statusCode).toBe(200);
    expect(requestJson).toHaveBeenCalledExactlyOnceWith("PUT", "/api/machines/local/config", { config: { sessionNaming } });
    expect(response.json<PiWebUiConfigResponse>().config.sessionNaming).toEqual(sessionNaming);
    expect(response.json<PiWebUiConfigResponse>().effectiveConfig.sessionNaming).toEqual(sessionNaming);
    const after = await appTestContext.app.inject({ method: "GET", url: "/api/config" });
    expect(after.json()).toEqual(before.json());
  });

  it("forwards only the validated remote selected-machine patch to the target local config route", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const patch: PiWebUiConfigValues = {
      plugins: { info: { enabled: false } },
      pathAccess: { allowedPaths: ["/srv/remote"] },
      uploads: { defaultFolder: "remote\\uploads" },
      maxUploadBytes: 4096,
      spawnSessions: true,
      agent: { command: "remote-agent", dir: "/srv/remote-agent" },
    };
    let persistedConfig = fullPiWebUiConfig();
    const requestJson = vi.fn<MachineClient["requestJson"]>((method, path, body) => {
      expect(path).toBe("/api/machines/local/config");
      if (method === "GET") return Promise.resolve({ statusCode: 200, headers: { "content-type": "application/json" }, body: piWebUiConfigResponse(persistedConfig) });
      persistedConfig = configFromMachineConfigWriteBody(body);
      return Promise.resolve({ statusCode: 200, headers: { "content-type": "application/json" }, body: piWebUiConfigResponse(persistedConfig) });
    });
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: patch },
    });

    const expectedPatch = { ...patch, uploads: { defaultFolder: "remote/uploads" } };
    expect(response.statusCode).toBe(200);
    // No remote generic /api/config pre-read or merge: exactly one PUT of the patch.
    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson).toHaveBeenCalledWith("PUT", "/api/machines/local/config", { config: expectedPatch });
    expect(response.json<PiWebUiConfigResponse>().config).toEqual({
      plugins: { info: { enabled: false } },
      pathAccess: { allowedPaths: ["/srv/remote"] },
      uploads: { defaultFolder: "remote/uploads" },
      maxUploadBytes: 4096,
      spawnSessions: true,
      agent: { command: "remote-agent", dir: "/srv/remote-agent" },
    });
  });

  it("rejects a false-success agent profile write from an older remote machine", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const legacyConfig = fullPiWebUiConfig();
    delete legacyConfig.agent;
    const requestJson = vi.fn<MachineClient["requestJson"]>(() => Promise.resolve({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: piWebUiConfigResponse(legacyConfig),
    }));
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: { agent: { command: "remote-agent", dir: "/srv/remote-agent" } } },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: "Remote machine did not persist the requested agent profile",
      machineId: remote.id,
    });
    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson).toHaveBeenCalledWith("PUT", "/api/machines/local/config", {
      config: { agent: { command: "remote-agent", dir: "/srv/remote-agent" } },
    });
  });

  it("verifies an explicit remote profile reset instead of treating an empty profile as no patch", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const requestJson = vi.fn<MachineClient["requestJson"]>((method) => {
      const config = fullPiWebUiConfig();
      if (method === "PUT") delete config.agent;
      return Promise.resolve({ statusCode: 200, headers: { "content-type": "application/json" }, body: piWebUiConfigResponse(config) });
    });
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: { agent: {} } },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "Remote machine did not persist the requested agent profile" });
    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson).toHaveBeenCalledWith("PUT", "/api/machines/local/config", {
      config: { agent: {} },
    });
  });

  it("keeps non-profile selected-machine saves compatible with older remote machines", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const legacyConfig = fullPiWebUiConfig();
    delete legacyConfig.agent;
    const requestJson = vi.fn<MachineClient["requestJson"]>((method, _path, body) => {
      const config = method === "PUT" ? configFromMachineConfigWriteBody(body) : legacyConfig;
      return Promise.resolve({ statusCode: 200, headers: { "content-type": "application/json" }, body: piWebUiConfigResponse(config) });
    });
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: { spawnSessions: true } },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<PiWebUiConfigResponse>().config.spawnSessions).toBe(true);
    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson).toHaveBeenCalledWith("PUT", "/api/machines/local/config", { config: { spawnSessions: true } });
  });

  it("preserves foreign-platform agent paths while the target verifies persistence", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const windowsAgent = { command: "C:\\tools\\pi.exe", dir: "C:\\agent-profiles\\work" };
    const requestJson = vi.fn<MachineClient["requestJson"]>((method, _path, body) => {
      const config = method === "PUT" ? configFromMachineConfigWriteBody(body) : fullPiWebUiConfig();
      return Promise.resolve({ statusCode: 200, headers: { "content-type": "application/json" }, body: piWebUiConfigResponse(config) });
    });
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: { agent: windowsAgent } },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<PiWebUiConfigResponse>().config.agent).toEqual(windowsAgent);
    expect(requestJson).toHaveBeenCalledTimes(1);
    expect(requestJson).toHaveBeenCalledWith("PUT", "/api/machines/local/config", {
      config: { agent: windowsAgent },
    });
  });

  it("rejects unsafe remote selected-machine config keys before proxying", async () => {
    const addResponse = await appTestContext.app.inject({ method: "POST", url: "/api/machines", payload: { name: "Remote", baseUrl: "https://remote.example.test/" } });
    const remote = addResponse.json<{ id: string }>();
    const requestJson = vi.fn<MachineClient["requestJson"]>();
    appTestContext.remoteClient = fakeRemoteClient({ requestJson });

    const response = await appTestContext.app.inject({
      method: "PUT",
      url: `/api/machines/${remote.id}/config`,
      payload: { config: { host: "0.0.0.0", allowedHosts: true, shortcuts: { "core:view.chat": "mod+1" }, spawnSessions: true } },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toContain("PI WEBUI selected-machine config key is not allowed: host");
    expect(requestJson).not.toHaveBeenCalled();
  });
});
