import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PI_WEBUI_CAPABILITIES } from "../../../shared/capabilities";
import type { HostSpeechSpeakRequest, ModelTierLadder, PiWebUiConfigValues, SpeechInputSettingsUpdate, StarterModelPolicyPreference, TerminalCommandRun, UtilityModelSettingsUpdate, Workspace } from "../../../shared/apiTypes";
import { UTILITY_MODEL_SESSION_ONLY } from "../../../shared/apiTypes";
import { SPEECH_INPUT_MAX_TRANSCRIPT_BYTES, type SpeechInputAudioMimeType } from "../../../shared/speechInputAudio";
import { api, configApi, filesApi, gitApi, learnedSkillsApi, machinesApi, memoryApi, modelTiersApi, modelsConfigApi, piPackagesApi, piWebUiApi, pluginsApi, projectsApi, sessionsApi, skillsConfigApi, speechInputApi, terminalsApi, ttsApi, utilityModelsApi, workspacesApi } from "./clients";
import { HttpRequestError } from "./http";

const workspace: Workspace = {
  id: "w/1",
  projectId: "p 1",
  path: "/repo",
  label: "repo",
  isMain: true,
  isGitRepo: true,
  isGitWorktree: true,
};

function piWebUiStatusResponse() {
  return {
    packageName: "@hyperdreamer/pi-webui",
    generatedAt: "now",
    components: {
      web: { component: "web", label: "PI WEBUI", available: true, stale: false },
      sessiond: { component: "sessiond", label: "PI WEBUI Session Daemon", available: true, stale: false },
    },
    release: { packageName: "@hyperdreamer/pi-webui", updateAvailable: false },
    commands: {},
    messages: [],
  };
}

const commandRun: TerminalCommandRun = {
  id: "run1",
  origin: "core",
  projectId: workspace.projectId,
  workspaceId: workspace.id,
  terminalId: "t1",
  title: "Build",
  command: "npm test",
  status: "running",
  createdAt: "2026-05-25T00:00:00.000Z",
  metadata: {},
};

beforeEach(() => {
  vi.stubGlobal("document", { baseURI: "https://pi.example.test/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("host speech API", () => {
  it("uses only local gateway TTS paths with exact request options under a nested base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const input: HostSpeechSpeakRequest = { runId: "run-1", text: "Hello", voice: "Ada", rate: 20 };
    const fetchMock = stubSequenceFetch([
      jsonResponse({ available: true, voices: [{ name: "Ada", language: "en-US" }] }),
      jsonResponse({ runId: "run-1", outcome: "ended" }),
      jsonResponse({ runId: "run-1", stopped: true }),
    ]);
    const signal = new AbortController().signal;

    await expect(ttsApi.status()).resolves.toEqual({ available: true, voices: [{ name: "Ada", language: "en-US" }] });
    await expect(ttsApi.speak(input, signal)).resolves.toEqual({ runId: "run-1", outcome: "ended" });
    await expect(ttsApi.stop("run-1")).resolves.toEqual({ runId: "run-1", stopped: true });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/tts",
      "https://pi.example.test/nested/pi-webui/api/tts/speak",
      "https://pi.example.test/nested/pi-webui/api/tts/stop",
    ]);
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[1]).toMatchObject({ method: "POST", signal });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual(input);
    expect(fetchCall(fetchMock, 2)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ runId: "run-1" });
    expect(fetchMock.mock.calls.some(([url]) => toUrl(url).pathname.includes("/machines/"))).toBe(false);
  });
});
describe("speech input settings API", () => {
  it("reads and saves settings through the gateway-only path with exact request options under a nested base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = {
      contractVersion: 1,
      revision: "00000000-0000-4000-8000-000000000001",
      settings: { provider: "auto", cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" } },
      credential: { configured: false, resolution: "missing" },
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse(response),
      jsonResponse({ ...response, revision: "00000000-0000-4000-8000-000000000002" }),
    ]);

    const current = await speechInputApi.settings();
    const update: SpeechInputSettingsUpdate = {
      expectedRevision: current.revision,
      settings: { provider: "auto", cloud: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" } },
      credential: { action: "preserve" },
    };
    await speechInputApi.saveSettings(update);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/speech-input/settings",
      "https://pi.example.test/nested/pi-webui/api/speech-input/settings",
    ]);
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual(update);
    expect(fetchMock.mock.calls.some(([url]) => toUrl(url).pathname.includes("/machines/"))).toBe(false);
  });
});

describe("speech input transcription API", () => {
  it("posts a raw Blob with explicit MIME and cancellation through the gateway-only nested path", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ text: "transcript" });
    const audio = new Blob(["opus audio"], { type: "audio/webm;codecs=opus" });
    const mimeType: SpeechInputAudioMimeType = "audio/webm;codecs=opus";
    const signal = new AbortController().signal;

    await expect(speechInputApi.transcribe(audio, mimeType, signal)).resolves.toEqual({ text: "transcript" });

    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/speech-input/transcribe");
    expect(init).toMatchObject({ method: "POST", body: audio, signal });
    expect(new Headers(init?.headers).get("content-type")).toBe(mimeType);
    expect(fetchMock.mock.calls.some(([requestUrl]) => toUrl(requestUrl).pathname.includes("/machines/"))).toBe(false);
  });
});

describe("speech input polishing API", () => {
  it("posts exactly the raw text through the nested gateway path and forwards cancellation", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ text: "polished transcript" });
    const signal = new AbortController().signal;

    await expect(speechInputApi.polish("raw transcript", signal)).resolves.toBe("polished transcript");

    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/speech-input/polish");
    expect(init).toMatchObject({ method: "POST", signal });
    expect(JSON.parse(requestBody(init))).toEqual({ text: "raw transcript" });
    expect(fetchMock.mock.calls.some(([requestUrl]) => toUrl(requestUrl).pathname.includes("/machines/"))).toBe(false);
  });

  const malformedResponses: readonly [string, unknown][] = [
    ["unknown fields", { text: "polished", extra: "private transcript" }],
    ["empty text", { text: "" }],
    ["oversized text", { text: "x".repeat(SPEECH_INPUT_MAX_TRANSCRIPT_BYTES + 1) }],
    ["non-object", ["polished"]],
  ];

  it.each(malformedResponses)("rejects %s responses with one safe generic error", async (_label, responseBody) => {
    const fetchMock = stubJsonFetch(responseBody);

    const error = await speechInputApi.polish("captured private transcript").catch((value: unknown) => value);
    const rejection = requiredError(error);

    expect(rejection.message).toBe("Speech input polishing failed.");
    expect(rejection.message).not.toContain("captured private transcript");
    expect(rejection.message).not.toContain("private transcript");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("maps unavailable HTTP responses without exposing the response body", async () => {
    const secret = "provider body with captured transcript";
    const fetchMock = stubResponseFetch(new Response(JSON.stringify({ error: secret }), {
      status: 503,
      headers: { "content-type": "application/json" },
    }));

    const error = await speechInputApi.polish("raw transcript").catch((value: unknown) => value);
    const rejection = requiredError(error);

    expect(rejection.message).toBe("Speech input polishing failed.");
    expect(rejection.message).not.toContain(secret);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("machine-scoped runtime API", () => {
  it("reads machine PI WEBUI status through the gateway route", async () => {
    const fetchMock = stubJsonFetch(piWebUiStatusResponse());

    await piWebUiApi.piWebUiStatus("remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/pi-webui/status");
  });

  it("reads uncached dynamic system metrics through the gateway route", async () => {
    const fetchMock = stubJsonFetch({
      generatedAt: "2026-03-10T12:00:00.000Z",
      memory: { totalBytes: 1_000, usedBytes: 750, freeBytes: 250, usagePercent: 75 },
      network: { downloadSpeedBytesPerSecond: 1_500_000, uploadSpeedBytesPerSecond: 250_000 },
    });
    await piWebUiApi.systemMetrics("remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/pi-webui/system-metrics");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("requests an uncached update check through the local status route", async () => {
    const fetchMock = stubJsonFetch(piWebUiStatusResponse());

    await piWebUiApi.checkForUpdates();

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/pi-webui/status?refresh=1");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("requests an uncached update check through the selected machine route", async () => {
    const fetchMock = stubJsonFetch(piWebUiStatusResponse());

    await piWebUiApi.checkForUpdates("remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/pi-webui/status?refresh=1");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("reads machine runtime through the gateway route", async () => {
    const response = { machineId: "remote a", ok: true, checkedAt: "now", capabilities: [PI_WEBUI_CAPABILITIES.sessionsDeleteArchived] };
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    await machinesApi.runtime("remote a");
    await machinesApi.runtime("remote a", true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/runtime");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/runtime?refresh=1");
    expect(fetchCall(fetchMock, 1)[1]?.cache).toBe("no-store");
  });
});

describe("memory snapshot API", () => {
  it("uses an application-relative encoded selected-machine snapshot path", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ kind: "unavailable" });

    await expect(memoryApi.snapshot("/repo with spaces/?", "remote /?")).resolves.toEqual({ kind: "unavailable" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/agent-memory/snapshot?projectPath=%2Frepo+with+spaces%2F%3F");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });
});

describe("learned skills snapshot API", () => {
  it("uses an application-relative encoded selected-machine snapshot path", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ kind: "unavailable" });

    await expect(learnedSkillsApi.snapshot("/repo with spaces/?", "remote /?")).resolves.toEqual({ kind: "unavailable" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/agent-skills/snapshot?projectPath=%2Frepo+with+spaces%2F%3F");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
  });

  it("keeps the aggregate memory snapshot entry and exposes learned skills without collision", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const memoryResponse = {
      kind: "data",
      globalEntries: [{ id: "memory:global", content: "Global memory" }],
      projectEntries: [],
    };
    const skillsResponse = {
      kind: "data",
      globalSkills: [{
        id: "pi-hermes-memory:global",
        name: "global",
        description: "Global skill",
        filePath: "/agent/pi-hermes-memory/skills/global/SKILL.md",
        version: 2,
      }],
      projectSkills: [],
    };
    const fetchMock = stubSequenceFetch([jsonResponse(memoryResponse), jsonResponse(skillsResponse)]);

    await expect(api.snapshot("/repo with spaces/?", "remote /?")).resolves.toEqual(memoryResponse);
    await expect(api.learnedSkills.snapshot("/repo with spaces/?", "remote /?")).resolves.toEqual(skillsResponse);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/agent-memory/snapshot?projectPath=%2Frepo+with+spaces%2F%3F",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/agent-skills/snapshot?projectPath=%2Frepo+with+spaces%2F%3F",
    ]);
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[1]?.cache).toBe("no-store");
  });
});

describe("project usage API", () => {
  it("posts the count scope through an encoded selected-machine route under a nested base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ sessionCount: 3 });
    const input = { projectPath: "/repo with spaces", liveCwds: ["/repo with spaces", "/repo with spaces/.worktrees/a"] };

    await expect(projectsApi.projectUsageCount(input, "remote /?")).resolves.toEqual({ sessionCount: 3 });

    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions/project-usage/count");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual(input);
  });
});

describe("closeProjectTree", () => {
  it("posts to the close-tree path and parses the closed ids", async () => {
    const fetchMock = stubJsonFetch({ closedProjectIds: ["root", "child"] });

    await expect(projectsApi.closeProjectTree("root")).resolves.toEqual({ closedProjectIds: ["root", "child"] });
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/projects/root/close-tree");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("encodes the project id", async () => {
    const fetchMock = stubJsonFetch({ closedProjectIds: ["a/b"] });

    await projectsApi.closeProjectTree("a/b");

    expect(fetchMock.mock.calls[0]?.[0]).toContain("/projects/a%2Fb/close-tree");
  });

  it("rejects a response without closedProjectIds", async () => {
    stubJsonFetch({ closed: true });

    await expect(projectsApi.closeProjectTree("root")).rejects.toThrow();
  });
});

describe("project pin API", () => {
  it("posts pin and unpin to encoded selected-machine routes", async () => {
    const pinned = [{ id: "p 1", name: "Repo", path: "/repo", createdAt: "2026-08-06T00:00:00.000Z", pinned: true }];
    const pinFetch = stubJsonFetch(pinned);

    await expect(projectsApi.pinProject("p 1", "remote /?")).resolves.toEqual(pinned);

    const [pinUrl, pinInit] = fetchCall(pinFetch, 0);
    expect(pinUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/projects/p%201/pin");
    expect(pinInit?.method).toBe("POST");

    const unpinned = [{ id: "p 1", name: "Repo", path: "/repo", createdAt: "2026-08-06T00:00:00.000Z" }];
    const unpinFetch = stubJsonFetch(unpinned);

    await expect(projectsApi.unpinProject("p 1", "remote /?")).resolves.toEqual(unpinned);

    const [unpinUrl, unpinInit] = fetchCall(unpinFetch, 0);
    expect(unpinUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/projects/p%201/unpin");
    expect(unpinInit?.method).toBe("POST");
  });
});

describe("settings config and plugin APIs", () => {
  it.each(["local", "remote /?"])("reads saves and clears naming for %s under a nested base", async (machineId) => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const configured = { sessionNaming: { prompt: "Use Chinese", maxLength: 12 } };
    const clear = { sessionNaming: {} };
    const fetchMock = stubSequenceFetch([
      jsonResponse(piWebUiConfigResponse(configured)),
      jsonResponse(piWebUiConfigResponse(configured)),
      jsonResponse(piWebUiConfigResponse(clear)),
    ]);

    await expect(configApi.config(machineId)).resolves.toMatchObject({ config: configured, effectiveConfig: configured });
    await expect(configApi.saveConfig(configured, machineId)).resolves.toMatchObject({ config: configured });
    await expect(configApi.saveConfig(clear, machineId)).resolves.toMatchObject({ config: clear, effectiveConfig: clear });

    const url = `https://pi.example.test/nested/pi-webui/api/machines/${encodeURIComponent(machineId)}/config`;
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([url, url, url]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: configured });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ config: clear });
  });

  it("preserves gateway config and plugin routes by default", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse(piWebUiConfigResponse({ host: "127.0.0.1" })),
      jsonResponse(piWebUiConfigResponse({ spawnSessions: true })),
      jsonResponse(piWebUiPluginsResponse()),
    ]);

    await expect(configApi.config()).resolves.toMatchObject({ config: { host: "127.0.0.1" } });
    await expect(configApi.saveConfig({ spawnSessions: true })).resolves.toMatchObject({ config: { spawnSessions: true } });
    await expect(pluginsApi.plugins()).resolves.toEqual(piWebUiPluginsResponse());

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/config",
      "https://pi.example.test/api/config",
      "https://pi.example.test/api/plugins",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: { spawnSessions: true } });
  });

  it("uses machine-scoped config and plugin routes when a machine id is provided", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse(piWebUiConfigResponse({ spawnSessions: false })),
      jsonResponse(piWebUiConfigResponse({ spawnSessions: true })),
      jsonResponse(piWebUiPluginsResponse()),
    ]);

    await expect(configApi.config("remote a")).resolves.toMatchObject({ config: { spawnSessions: false } });
    await expect(configApi.saveConfig({ spawnSessions: true }, "remote a")).resolves.toMatchObject({ config: { spawnSessions: true } });
    await expect(pluginsApi.plugins("remote a")).resolves.toEqual(piWebUiPluginsResponse());

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20a/config",
      "https://pi.example.test/api/machines/remote%20a/config",
      "https://pi.example.test/api/machines/remote%20a/plugins",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ config: { spawnSessions: true } });
  });
});

describe("Models configuration API", () => {
  it("discovers models through the selected machine route", async () => {
    const input = {
      providerName: "custom",
      provider: {
        api: "openai-completions",
        baseUrl: "https://models.example.test/v1",
        apiKey: "$MODEL_API_KEY",
      },
    };
    const fetchMock = stubJsonFetch({ models: [{ id: "gpt-test", name: "GPT Test" }] });

    await expect(modelsConfigApi.discover(input, "remote /?")).resolves.toEqual({
      models: [{ id: "gpt-test", name: "GPT Test" }],
    });

    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/models-config/discover");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual(input);
  });

  it("reads the limits sidecar through the nested-deployment machine route", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ contractVersion: 1, revision: 2, admission: "ready", source: "accepted-document" });

    await expect(modelsConfigApi.limitsStatus("remote /?")).resolves.toEqual({
      contractVersion: 1,
      revision: 2,
      admission: "ready",
      source: "accepted-document",
    });

    const [url] = fetchCall(fetchMock, 0);
    expect(toUrl(url).pathname).toBe("/nested/pi-webui/api/machines/remote%20%2F%3F/models-config/limits");
  });

  it("throws a structured models configuration error for a failed save and parses a successful revision", async () => {
    const body = {
      error: "Tokens per minute must be a whole number.",
      code: "MODELS_CONFIG_INVALID_LIMITS",
      file: "models.json",
      provider: "acme",
      modelId: "demo",
      field: "tpm",
      occurrence: 0,
      reason: "not-a-number",
    };
    stubSequenceFetch([
      new Response(JSON.stringify(body), { status: 400, headers: { "content-type": "application/json" } }),
      jsonResponse({ success: true, contractVersion: 1, revision: 7 }),
    ]);

    await expect(modelsConfigApi.save({ providers: {} })).rejects.toMatchObject({
      name: "ModelsConfigRequestError",
      status: 400,
      message: body.error,
      details: {
        code: "MODELS_CONFIG_INVALID_LIMITS",
        file: "models.json",
        provider: "acme",
        modelId: "demo",
        field: "tpm",
        occurrence: 0,
        reason: "not-a-number",
      },
    });

    await expect(modelsConfigApi.save({ providers: {} })).resolves.toEqual({ success: true, contractVersion: 1, revision: 7 });
  });
});

describe("Utility model settings API", () => {
  it("uses an encoded application-relative machine route and preserves version 2 thinking bindings", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = utilityModelSettingsV2Response();
    const update = {
      lightweight: { provider: "openai", id: "gpt-small", thinkingLevel: "xhigh" },
      context: null,
    } satisfies UtilityModelSettingsUpdate;
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    await expect(utilityModelsApi.settings("remote /?")).resolves.toEqual(response);
    await expect(utilityModelsApi.save(update, 2, "remote /?")).resolves.toEqual(response);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(requestBody(fetchCall(fetchMock, 1)[1])).toBe(JSON.stringify({ settings: update }));
  });

  it("accepts version 1 responses and projects explicit thinking bindings before saving", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = utilityModelSettingsResponse();
    const update = {
      lightweight: { provider: "openai", id: "gpt-small", thinkingLevel: "xhigh" },
      context: null,
    } satisfies UtilityModelSettingsUpdate;
    const partialUpdate = { lightweight: update.lightweight } satisfies UtilityModelSettingsUpdate;
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response), jsonResponse(response)]);

    await expect(utilityModelsApi.settings("remote /?")).resolves.toEqual(response);
    await expect(utilityModelsApi.save(update, 1, "remote /?")).resolves.toEqual(response);
    await expect(utilityModelsApi.save(partialUpdate, 1, "remote /?")).resolves.toEqual(response);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
    ]);
    expect(requestBody(fetchCall(fetchMock, 1)[1])).toBe(JSON.stringify({
      settings: {
        lightweight: { provider: "openai", id: "gpt-small" },
        context: null,
      },
    }));
    expect(requestBody(fetchCall(fetchMock, 2)[1])).toBe(JSON.stringify({
      settings: { lightweight: { provider: "openai", id: "gpt-small" } },
    }));
  });

  it("sends the session-only Context sentinel unchanged to a version 3 runtime under a nested base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = utilityModelSettingsV3Response();
    const update = {
      lightweight: { provider: "openai", id: "gpt-small", thinkingLevel: "xhigh" },
      context: UTILITY_MODEL_SESSION_ONLY,
    } satisfies UtilityModelSettingsUpdate;
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    await expect(utilityModelsApi.settings("remote /?")).resolves.toEqual(response);
    await expect(utilityModelsApi.save(update, 3, "remote /?")).resolves.toEqual(response);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/utility-models",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(requestBody(fetchCall(fetchMock, 1)[1])).toBe(JSON.stringify({
      settings: {
        lightweight: { provider: "openai", id: "gpt-small", thinkingLevel: "xhigh" },
        context: "session",
      },
    }));
  });

  it("accepts a version 3 sentinel response from the settings endpoint", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = utilityModelSettingsV3Response();
    stubSequenceFetch([jsonResponse(response)]);

    const parsed = await utilityModelsApi.settings("remote /?");

    expect(parsed).toEqual(response);
    expect(parsed.settings.context).toBe(UTILITY_MODEL_SESSION_ONLY);
  });

  it("throws before any request when a version 1 runtime would receive the sentinel", () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(() => utilityModelsApi.save({ context: UTILITY_MODEL_SESSION_ONLY }, 1, "local"))
      .toThrow(/contract version 1/u);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Model tier settings API", () => {
  it("uses an encoded application-relative machine route and sends a complete ladder PUT", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = modelTierSettingsResponse();
    const ladder = response.ladder;
    const fetchMock = stubSequenceFetch([jsonResponse(response), jsonResponse(response)]);

    await expect(modelTiersApi.settings("remote /?")).resolves.toEqual(response);
    await expect(modelTiersApi.save(ladder, "remote /?")).resolves.toEqual(response);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/model-tiers",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/model-tiers",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ ladder });
  });
});

describe("Skills configuration API", () => {
  it("uses encoded machine-scoped paths for listing, toggling, discovery, installation, and updates", async () => {
    const skill = {
      name: "testing",
      description: "Test a project safely.",
      filePath: "/repo/.pi/skills/testing/SKILL.md",
      baseDir: "/repo/.pi/skills/testing",
      disableModelInvocation: false,
      sourceInfo: { scope: "project" },
      install: {
        package: "owner/repo@testing",
        scope: "project" as const,
        source: "owner/repo",
        canCheckForUpdates: true,
      },
    };
    const cwd = "/repo with spaces";
    const machineId = "remote /?";
    const fetchMock = stubSequenceFetch([
      jsonResponse({ skills: [skill] }),
      jsonResponse({ success: true }),
      jsonResponse({ results: [{ package: "owner/repo@testing", installs: "2K installs", url: "https://skills.sh/owner/repo/testing" }] }),
      jsonResponse({ success: true }),
      jsonResponse({ updates: [{ package: "owner/repo@testing", scope: "project", state: "up-to-date", currentVersion: "current" }] }),
      jsonResponse({ success: true, skill }),
    ]);

    await expect(skillsConfigApi.list(cwd, machineId)).resolves.toEqual({ skills: [skill] });
    await expect(skillsConfigApi.toggle({ cwd, filePath: skill.filePath, disableModelInvocation: true }, machineId)).resolves.toEqual({ success: true });
    await expect(skillsConfigApi.search({ query: "test & validate", limit: 12 }, machineId)).resolves.toEqual({ results: [{ package: "owner/repo@testing", installs: "2K installs", url: "https://skills.sh/owner/repo/testing" }] });
    await expect(skillsConfigApi.install({ cwd, package: "owner/repo@testing", scope: "project" }, machineId)).resolves.toEqual({ success: true });
    await expect(skillsConfigApi.check({ cwd, package: "owner/repo@testing", scope: "project" }, machineId)).resolves.toEqual({ updates: [{ package: "owner/repo@testing", scope: "project", state: "up-to-date", currentVersion: "current" }] });
    await expect(skillsConfigApi.update({ cwd, package: "owner/repo@testing", scope: "project" }, machineId)).resolves.toEqual({ success: true, skill });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills?cwd=%2Frepo+with+spaces",
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills",
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills/search",
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills/install",
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills/check",
      "https://pi.example.test/api/machines/remote%20%2F%3F/skills/update",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PATCH");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd, filePath: skill.filePath, disableModelInvocation: true });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ query: "test & validate", limit: 12 });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 3)[1]))).toEqual({ cwd, package: "owner/repo@testing", scope: "project" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 4)[1]))).toEqual({ cwd, package: "owner/repo@testing", scope: "project" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 5)[1]))).toEqual({ cwd, package: "owner/repo@testing", scope: "project" });
  });
});

describe("Pi package API", () => {
  it("preserves the legacy local Pi package-management routes by default", async () => {
    const packages = [{ source: "npm:@acme/tools", scope: "user", filtered: false, installedPath: "/home/test/.pi/packages/tools" }];
    const fetchMock = stubSequenceFetch([
      jsonResponse({ packages }),
      jsonResponse({ action: "install", source: "npm:@acme/new-tools", packages }),
      jsonResponse({ action: "remove", source: "../project-tools", scope: "project", removed: true, packages }),
      jsonResponse({ action: "update", source: "npm:@acme/tools", packages }),
      jsonResponse({ action: "update", packages }),
    ]);

    await expect(piPackagesApi.packages("/repo with spaces")).resolves.toEqual({ packages });
    await piPackagesApi.install("/repo with spaces", "npm:@acme/new-tools");
    await piPackagesApi.remove("/repo with spaces", "../project-tools", "project");
    await piPackagesApi.update("/repo with spaces", "npm:@acme/tools");
    await piPackagesApi.update("/repo with spaces");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/pi-packages?cwd=%2Frepo+with+spaces",
      "https://pi.example.test/api/pi-packages/install",
      "https://pi.example.test/api/pi-packages/remove",
      "https://pi.example.test/api/pi-packages/update",
      "https://pi.example.test/api/pi-packages/update",
    ]);
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: "/repo with spaces", source: "npm:@acme/new-tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ cwd: "/repo with spaces", source: "../project-tools", scope: "project" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 3)[1]))).toEqual({ cwd: "/repo with spaces", source: "npm:@acme/tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 4)[1]))).toEqual({ cwd: "/repo with spaces" });
  });

  it("preserves unknown package mutation identity and retryability on the rejected API error", async () => {
    const fetchMock = stubSequenceFetch([new Response(JSON.stringify({
      error: "The package mutation outcome is unknown.",
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-a",
      retryable: true,
    }), { status: 503, headers: { "content-type": "application/json" } })]);

    await expect(piPackagesApi.install("/repo", "npm:@acme/tools", "remote-a")).rejects.toMatchObject({
      name: "HttpRequestError",
      status: 503,
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-a",
      retryable: true,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://pi.example.test/api/machines/remote-a/pi-packages/install");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: "/repo", source: "npm:@acme/tools" });
  });

  it("uses machine-scoped Pi package-management routes when a machine id is provided", async () => {
    const packages = [{ source: "npm:@acme/tools", scope: "user", filtered: false, installedPath: "/home/test/.pi/packages/tools" }];
    const fetchMock = stubSequenceFetch([
      jsonResponse({ packages }),
      jsonResponse({ packages }),
      jsonResponse({ action: "install", source: "npm:@acme/new-tools", packages }),
      jsonResponse({ action: "remove", source: "../project-tools", removed: true, packages }),
      jsonResponse({ action: "update", packages }),
    ]);

    await expect(piPackagesApi.packages("/repo", "local")).resolves.toEqual({ packages });
    await expect(piPackagesApi.packages("/repo", "remote a")).resolves.toEqual({ packages });
    await piPackagesApi.install("/repo", "npm:@acme/new-tools", "remote a");
    await piPackagesApi.remove("/repo", "../project-tools", undefined, "remote a");
    await piPackagesApi.update("/repo", undefined, "remote a");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/local/pi-packages?cwd=%2Frepo",
      "https://pi.example.test/api/machines/remote%20a/pi-packages?cwd=%2Frepo",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/install",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/remove",
      "https://pi.example.test/api/machines/remote%20a/pi-packages/update",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ cwd: "/repo", source: "npm:@acme/new-tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 3)[1]))).toEqual({ cwd: "/repo", source: "../project-tools" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 4)[1]))).toEqual({ cwd: "/repo" });
  });
});

describe("session API compatibility", () => {
  it("forwards one selection signal through every abortable session read", async () => {
    const signal = new AbortController().signal;
    const fetchMock = stubSequenceFetch([
      jsonResponse([]),
      jsonResponse({ messages: [], start: 0, total: 0 }),
      jsonResponse({
        sessionId: "s1",
        isStreaming: false,
        isCompacting: false,
        isBashRunning: false,
        pendingMessageCount: 0,
        queuedMessages: [],
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: 0,
      }),
      jsonResponse({ seq: 0, partial: null }),
    ]);

    await sessionsApi.sessions("/repo", "remote", signal);
    await sessionsApi.messages("s1", undefined, "remote", signal);
    await sessionsApi.status("s1", "remote", signal);
    await sessionsApi.streamSnapshot("s1", "remote", signal);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.every((call) => call[1]?.signal === signal)).toBe(true);
  });
  it("reads and updates session model policy through encoded nested-deployment routes", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const response = sessionModelPolicyResponse();
    const exact = { model: { provider: "openai", id: "gpt-exact" }, thinkingLevel: "medium" };
    const exactResponse = {
      ...response,
      policy: { mode: "exact", exact, tier: "advanced" },
      session: {
        ...response.session,
        modelPolicy: { mode: "exact", tier: "advanced", resolved: exact, ladderValid: true },
      },
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse(response),
      jsonResponse(response),
      jsonResponse(exactResponse),
    ]);
    const session = { id: "s/1", cwd: "/work tree" };

    await expect(sessionsApi.modelPolicy(session, "remote/one")).resolves.toEqual(response);
    await expect(sessionsApi.setModelPolicy(session, { mode: "tiered", tier: "advanced" }, "remote/one")).resolves.toEqual(response);
    await expect(sessionsApi.setModelPolicy(session, { mode: "exact", exact }, "remote/one")).resolves.toEqual(exactResponse);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/remote%2Fone/sessions/s%2F1/model-policy?cwd=%2Fwork+tree",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%2Fone/sessions/s%2F1/model-policy",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%2Fone/sessions/s%2F1/model-policy",
    ]);
    expect(fetchCall(fetchMock, 1)[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({
      cwd: "/work tree",
      policy: { mode: "tiered", tier: "advanced" },
    });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({
      cwd: "/work tree",
      policy: { mode: "exact", exact },
    });
  });

  it("remembers confirmed policy through encoded local and remote paths with no caller policy payload", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const preference: StarterModelPolicyPreference = {
      mode: "tiered",
      exact: {
        model: { provider: "openai", id: "gpt-confirmed" },
        thinkingLevel: "high",
      },
      tier: "advanced",
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse(preference),
      jsonResponse(preference),
      jsonResponse({ mode: "exact" }),
      jsonResponse({ ...preference, future: true }),
    ]);
    const session = { id: "s/1", cwd: "/work tree" };

    await expect(sessionsApi.rememberCurrentModelPolicy(session)).resolves.toEqual(preference);
    await expect(sessionsApi.rememberCurrentModelPolicy(session, "remote/one")).resolves.toEqual(preference);
    await expect(sessionsApi.rememberCurrentModelPolicy(session)).rejects.toThrow(/exact/u);
    await expect(sessionsApi.rememberCurrentModelPolicy(session)).rejects.toThrow(/future|invalid/u);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/local/sessions/s%2F1/model-policy/remember?cwd=%2Fwork+tree",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%2Fone/sessions/s%2F1/model-policy/remember?cwd=%2Fwork+tree",
      "https://pi.example.test/nested/pi-webui/api/machines/local/sessions/s%2F1/model-policy/remember?cwd=%2Fwork+tree",
      "https://pi.example.test/nested/pi-webui/api/machines/local/sessions/s%2F1/model-policy/remember?cwd=%2Fwork+tree",
    ]);
    for (let index = 0; index < 4; index += 1) {
      expect(fetchCall(fetchMock, index)[1]?.method).toBe("POST");
      expect(fetchCall(fetchMock, index)[1]?.body).toBeUndefined();
    }
  });

  it("preserves the legacy start body when policy is omitted and adds only modelPolicy when provided", async () => {
    const session = {
      id: "s-1",
      path: "/sessions/s-1.jsonl",
      cwd: "/work tree",
      created: "2026-08-01T00:00:00.000Z",
      modified: "2026-08-01T00:00:00.000Z",
      messageCount: 0,
      firstMessage: "",
    };
    const fetchMock = stubSequenceFetch([jsonResponse(session), jsonResponse(session)]);

    await expect(sessionsApi.startSession("/work tree", "remote/one")).resolves.toEqual(session);
    await expect(sessionsApi.startSession("/work tree", "remote/one", { mode: "tiered", tier: "advanced" })).resolves.toEqual(session);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%2Fone/sessions",
      "https://pi.example.test/api/machines/remote%2Fone/sessions",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ cwd: "/work tree" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({
      cwd: "/work tree",
      modelPolicy: { mode: "tiered", tier: "advanced" },
    });
  });

  it("starts plus sessions through encoded application-relative local and remote paths with an exact body", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const session = {
      id: "s-1",
      path: "/sessions/s-1.jsonl",
      cwd: "/work tree",
      created: "2026-08-01T00:00:00.000Z",
      modified: "2026-08-01T00:00:00.000Z",
      messageCount: 0,
      firstMessage: "",
      creationSource: "session-list-plus",
    };
    const initialModelPolicy: StarterModelPolicyPreference = {
      mode: "tiered",
      exact: {
        model: { provider: "retired/provider", id: "remembered model" },
        thinkingLevel: "retired-level",
      },
      tier: "standard",
    };
    const fetchMock = stubSequenceFetch([jsonResponse(session), jsonResponse(session)]);

    await expect(sessionsApi.startPlusSession("/work tree", initialModelPolicy)).resolves.toEqual(session);
    await expect(sessionsApi.startPlusSession("/work tree", initialModelPolicy, "remote /?")).resolves.toEqual(session);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/nested/pi-webui/api/machines/local/sessions",
      "https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions",
    ]);
    for (let index = 0; index < 2; index += 1) {
      expect(fetchCall(fetchMock, index)[1]?.method).toBe("POST");
      expect(JSON.parse(requestBody(fetchCall(fetchMock, index)[1]))).toEqual({
        cwd: "/work tree",
        creationSource: "session-list-plus",
        initialModelPolicy,
      });
    }
  });

  it("reads and acknowledges daemon-owned unread state through encoded machine routes", async () => {
    const unread = {
      catalogId: "catalog-a",
      catalogRevision: 1,
      sessions: [{ sessionId: "s /?", cwd: "/repo", completionOrder: 1, completedAt: "2026-07-20T00:00:01.000Z" }],
    };
    const cleared = { catalogId: "catalog-a", catalogRevision: 2, sessions: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(unread), jsonResponse(cleared)]);

    await expect(sessionsApi.unreadCatalog("remote a")).resolves.toEqual(unread);
    await expect(sessionsApi.acknowledgeUnread({ id: "s /?", cwd: "/repo" }, "catalog-a", 1, "remote a")).resolves.toEqual(cleared);

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/unread");
    expect(fetchCall(fetchMock, 0)[1]?.cache).toBe("no-store");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%20%2F%3F/unread/acknowledge");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({
      cwd: "/repo",
      catalogId: "catalog-a",
      throughCompletionOrder: 1,
    });
  });

  it("reads and updates session defaults without creating a session", async () => {
    const response = {
      model: { provider: "openai", id: "gpt-default" },
      thinkingLevel: "high",
      models: [{ provider: "openai", id: "gpt-default" }],
      thinkingLevels: ["off", "low", "high"],
    };
    const responseWithPreference = {
      ...response,
      starterModelPolicyPreference: { mode: "tiered", tier: "advanced" },
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse(response),
      jsonResponse(response),
      jsonResponse(responseWithPreference),
    ]);

    await expect(sessionsApi.sessionDefaults("/repo with spaces", "remote /?")).resolves.toEqual(response);
    await expect(sessionsApi.updateSessionDefaults("/repo with spaces", { thinkingLevel: "low" }, "remote /?")).resolves.toEqual(response);
    await expect(sessionsApi.updateSessionDefaults(
      "/repo with spaces",
      { starterModelPolicyPreference: { mode: "tiered", tier: "advanced" } },
      "remote /?",
    )).resolves.toEqual(responseWithPreference);

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/session-defaults?cwd=%2Frepo%20with%20spaces");
    expect(fetchCall(fetchMock, 0)[1]?.method ?? "GET").toBe("GET");
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/session-defaults");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("PUT");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: "/repo with spaces", thinkingLevel: "low" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({
      cwd: "/repo with spaces",
      starterModelPolicyPreference: { mode: "tiered", tier: "advanced" },
    });
  });

  it("requests negotiated session defaults through local and selected-machine routes", async () => {
    const v2Defaults = {
      starterModelPolicyContractVersion: 2,
      model: { provider: "openai", id: "gpt-default" },
      thinkingLevel: "high",
      models: [{ provider: "openai", id: "gpt-default" }],
      thinkingLevels: ["off", "low", "high"],
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse(v2Defaults),
      jsonResponse(v2Defaults),
    ]);

    await expect(sessionsApi.sessionDefaultsV2("/repo with spaces")).resolves.toEqual(v2Defaults);
    await expect(sessionsApi.sessionDefaultsV2("/repo with spaces", "remote /?")).resolves.toEqual(v2Defaults);

    expect(fetchCall(fetchMock, 0)[0]).toBe(
      "https://pi.example.test/api/machines/local/session-defaults?cwd=%2Frepo+with+spaces&starterModelPolicyContract=2",
    );
    expect(fetchCall(fetchMock, 1)[0]).toBe(
      "https://pi.example.test/api/machines/remote%20%2F%3F/session-defaults?cwd=%2Frepo+with+spaces&starterModelPolicyContract=2",
    );
    expect(toUrl(fetchCall(fetchMock, 0)[0]).searchParams.getAll("starterModelPolicyContract")).toEqual(["2"]);
    expect(toUrl(fetchCall(fetchMock, 1)[0]).searchParams.getAll("starterModelPolicyContract")).toEqual(["2"]);
  });

  it("posts session cleanup preview and execute requests through the selected machine", async () => {
    const preview = { generatedAt: "2026-06-25T12:00:00.000Z", thresholds: { archiveIdleDays: 7 }, projects: [{ cwd: "/repo", archiveCount: 2, deleteCount: 0 }], totals: { archiveCount: 2, deleteCount: 0 } };
    const executed = { ...preview, archivedSessionIds: ["s1", "s2"], deletedSessionIds: [] };
    const fetchMock = stubSequenceFetch([jsonResponse(preview), jsonResponse(executed)]);

    await expect(sessionsApi.cleanupPreview({ archiveIdleDays: 7, deleteArchivedDays: null }, "remote a")).resolves.toEqual(preview);
    await expect(sessionsApi.cleanup({ archiveIdleDays: 7, projectCwds: ["/repo"] }, "remote a")).resolves.toEqual(executed);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/cleanup/preview");
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ archiveIdleDays: 7, deleteArchivedDays: null });
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/cleanup");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ archiveIdleDays: 7, projectCwds: ["/repo"] });
  });

  it("posts a complete reorder through the selected machine", async () => {
    const response = { orderedSessions: [{ id: "s /?", cwd: "/repo", manualOrder: 0 }] };
    const fetchMock = stubJsonFetch(response);
    const input = {
      cwd: "/repo",
      scope: { kind: "root" as const, cwd: "/repo" },
      pinned: false,
      catalogCwds: ["/repo"],
      orderedSessions: [{ id: "s /?", cwd: "/repo" }],
    };

    await expect(sessionsApi.reorder({ id: "s /?", cwd: "/repo" }, input, "remote /?"))
      .resolves.toEqual(response);

    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/reorder");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual(input);
  });

  it("posts bulk session mutation requests through the selected machine", async () => {
    const archived = { archived: true, archivedSessionIds: ["s 1"], failures: [{ sessionId: "s 2", error: "busy" }], generatedAt: "now" };
    const deleted = { deleted: true, deletedSessionIds: ["s 1"], failures: [], generatedAt: "later" };
    const fetchMock = stubSequenceFetch([jsonResponse(archived), jsonResponse(deleted)]);

    await expect(sessionsApi.archiveMany([{ id: "s 1", cwd: "/repo" }, "s 2"], "remote a")).resolves.toEqual(archived);
    await expect(sessionsApi.deleteArchivedMany([{ id: "s 1", cwd: "/repo" }], "remote a")).resolves.toEqual(deleted);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/bulk/archive");
    expect(fetchCall(fetchMock, 0)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 0)[1]))).toEqual({ sessions: [{ id: "s 1", cwd: "/repo" }, { id: "s 2" }] });
    expect(fetchCall(fetchMock, 1)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/bulk/delete-archived");
    expect(fetchCall(fetchMock, 1)[1]?.method).toBe("POST");
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ sessions: [{ id: "s 1", cwd: "/repo" }] });
  });

  it("keeps legacy session-id calls free of cwd context", async () => {
    const fetchMock = stubJsonFetch({ accepted: true });

    await sessionsApi.prompt("s 1", "hello", "followUp", "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%201/prompt");
    expect(JSON.parse(requestBody(init))).toEqual({ text: "hello", streamingBehavior: "followUp" });
  });

  it("adds cwd context when session refs include a workspace", async () => {
    const fetchMock = stubJsonFetch({ accepted: true });

    await sessionsApi.prompt({ id: "s 1", cwd: "/repo" }, "hello", undefined, "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%201/prompt");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo", text: "hello" });
  });

  it("clears a session queue through an encoded machine route and parses the returned status", async () => {
    const fetchMock = stubJsonFetch({
      sessionId: "s /?",
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      tokens: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, total: 6 },
      cost: 0.25,
      ignored: "not part of SessionStatus",
    });

    await expect(sessionsApi.clearQueue({ id: "s /?", cwd: "/repo with spaces" }, "remote /?")).resolves.toEqual({
      sessionId: "s /?",
      isStreaming: true,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, total: 6 },
      cost: 0.25,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/queue/clear");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces" });
  });

  it("posts session tree navigation through an encoded cwd-scoped machine route", async () => {
    const fetchMock = stubJsonFetch({ cancelled: false, editorText: "edit this" });
    const navigation = { targetId: "entry /?", expectedLeafId: "leaf-1", summary: { mode: "custom" as const, instructions: "focus on tests" } };

    await expect(sessionsApi.navigateTree({ id: "s /?", cwd: "/repo with spaces" }, navigation, "remote /?")).resolves.toEqual({ cancelled: false, editorText: "edit this" });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/tree/navigate");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo with spaces", ...navigation });
  });

  it("posts encoded per-message edit and fork actions with workspace context", async () => {
    const forkedSession = {
      id: "forked /?",
      path: "/sessions/forked.jsonl",
      cwd: "/repo with spaces",
      created: "2026-08-01T00:00:00.000Z",
      modified: "2026-08-01T00:01:00.000Z",
      messageCount: 2,
      firstMessage: "Start here",
    };
    const fetchMock = stubSequenceFetch([
      jsonResponse({ cancelled: false }),
      jsonResponse({ cancelled: false, session: forkedSession }),
    ]);
    const ref = { id: "s /?", cwd: "/repo with spaces" };

    await expect(sessionsApi.editFromHere(ref, "assistant /?", "remote /?")).resolves.toEqual({ cancelled: false });
    await expect(sessionsApi.forkFromHere(ref, "user /?", "remote /?")).resolves.toEqual({ cancelled: false, session: forkedSession });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [editUrl, editInit] = fetchCall(fetchMock, 0);
    expect(editUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/messages/edit-from-here");
    expect(editInit?.method).toBe("POST");
    expect(JSON.parse(requestBody(editInit))).toEqual({ cwd: "/repo with spaces", entryId: "assistant /?" });
    const [forkUrl, forkInit] = fetchCall(fetchMock, 1);
    expect(forkUrl).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/messages/fork");
    expect(forkInit?.method).toBe("POST");
    expect(JSON.parse(requestBody(forkInit))).toEqual({ cwd: "/repo with spaces", entryId: "user /?" });
  });

  it("keeps session tree navigation under a canonical nested deployment base", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch({ cancelled: false });

    await sessionsApi.navigateTree(
      { id: "session /?", cwd: "/nested/repo" },
      { targetId: "entry-1", expectedLeafId: "leaf-1", summary: { mode: "none" } },
      "remote /?",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions/session%20%2F%3F/tree/navigate");
  });

  it("reads a selected session's system prompt through an encoded machine route with cwd context", async () => {
    const fetchMock = stubJsonFetch({ systemPrompt: "Follow project instructions." });

    await expect(sessionsApi.systemPrompt({ id: "s /?", cwd: "/repo with spaces" }, "remote /?")).resolves.toEqual({ systemPrompt: "Follow project instructions." });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/system-prompt?cwd=%2Frepo+with+spaces");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("reads a session stream snapshot through an encoded machine route with cwd context", async () => {
    const fetchMock = stubJsonFetch({ seq: 12, partial: { role: "assistant", content: [{ type: "text", text: "streaming" }] } });

    await expect(sessionsApi.streamSnapshot({ id: "s /?", cwd: "/repo with spaces" }, "remote /?")).resolves.toEqual({
      seq: 12,
      partial: { role: "assistant", content: [{ type: "text", text: "streaming" }] },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/stream-snapshot?cwd=%2Frepo+with+spaces");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("reads a session stream snapshot for a legacy session-id ref without cwd context", async () => {
    const fetchMock = stubJsonFetch({ seq: 0, partial: null });

    await expect(sessionsApi.streamSnapshot("s 1", "remote a")).resolves.toEqual({ seq: 0, partial: null });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/sessions/s%201/stream-snapshot");
  });

  it("uses encoded selected-session notification routes, cwd queries, and authoritative mutation cutoffs", async () => {
    const notification = { id: "daemon-a:1", message: "notice", truncated: false, severity: "warning", receivedAt: "2026-07-18T00:00:00.000Z", order: 1 };
    const summary = { sessionId: "s /?", cwd: "/repo with spaces", inboxRevision: 1, retainedCount: 1, discardedCount: 0, highestSeverity: "warning" };
    const inbox = { daemonInstanceId: "daemon-a", catalogRevision: 1, summary, notifications: [notification], dismissThrough: { order: 1, overflowWatermark: 0 } };
    const fetchMock = stubSequenceFetch([
      jsonResponse(inbox),
      jsonResponse(inbox),
      jsonResponse(inbox),
    ]);
    const ref = { id: "s /?", cwd: "/repo with spaces" };

    await sessionsApi.notificationInbox(ref, "remote /?");
    await sessionsApi.dismissNotification(ref, "daemon-a", "opaque/id?", "remote /?");
    await sessionsApi.dismissAllNotifications(ref, "daemon-a", { order: 1, overflowWatermark: 7 }, "remote /?");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications?cwd=%2Frepo+with+spaces",
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications/dismiss",
      "https://pi.example.test/api/machines/remote%20%2F%3F/sessions/s%20%2F%3F/notifications/dismiss-all",
    ]);
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 1)[1]))).toEqual({ cwd: ref.cwd, daemonInstanceId: "daemon-a", notificationId: "opaque/id?" });
    expect(JSON.parse(requestBody(fetchCall(fetchMock, 2)[1]))).toEqual({ cwd: ref.cwd, daemonInstanceId: "daemon-a", throughOrder: 1, throughOverflowWatermark: 7 });
  });
});

describe("session pin API", () => {
  const pinBody = {
    id: "s 1",
    path: "/repo/session.jsonl",
    cwd: "/repo",
    created: "2026-10-22T00:00:00.000Z",
    modified: "2026-10-22T00:00:00.000Z",
    messageCount: 0,
    firstMessage: "",
    pinned: true,
  };
  const unpinBody = { ...pinBody, pinned: false };

  it("returns the complete pinned session from the encoded nested remote route", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubSequenceFetch([jsonResponse(pinBody)]);

    const pinned = await sessionsApi.pin({ id: "s 1", cwd: "/repo" }, "remote /?");

    expect(pinned).toEqual(pinBody);
    expect(pinned.pinned).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions/s%201/pin");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo" });
  });

  it("returns the complete unpinned session from the encoded nested remote route", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubSequenceFetch([jsonResponse(unpinBody)]);

    const unpinned = await sessionsApi.unpin({ id: "s 1", cwd: "/repo" }, "remote /?");

    expect(unpinned).toEqual(unpinBody);
    expect(unpinned.pinned).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions/s%201/unpin");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ cwd: "/repo" });
  });

  it("surfaces an older remote's missing pin route as an HttpRequestError", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubSequenceFetch([
      new Response(JSON.stringify({ error: "API route not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    ]);

    const error = await sessionsApi.pin({ id: "s 1", cwd: "/repo" }, "remote /?").catch((value: unknown) => value);

    expect(error).toBeInstanceOf(HttpRequestError);
    if (!(error instanceof HttpRequestError)) throw new Error("Expected an HttpRequestError rejection");
    expect(error.name).toBe("HttpRequestError");
    expect(error.status).toBe(404);
    expect(error.message).toBe("API route not found");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/nested/pi-webui/api/machines/remote%20%2F%3F/sessions/s%201/pin");
  });
});

describe("machine-scoped file suggestion API", () => {
  it("uses the workspace-scoped route when the caller has enabled workspace-scoped suggestions", async () => {
    const fetchMock = stubJsonFetch([]);

    await filesApi.files("/repo", "README", { projectId: "p 1", workspaceId: "w/1", scope: "tracked", machineId: "remote a", workspaceScoped: true });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/files?q=README&scope=tracked");
  });

  it("falls back to the legacy cwd route when workspace-scoped suggestions are not enabled", async () => {
    const fetchMock = stubJsonFetch([]);

    await filesApi.files("/repo", "README", { projectId: "p 1", workspaceId: "w/1", scope: "tracked", machineId: "remote a" });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/files?q=README&scope=tracked&cwd=%2Frepo");
  });
});

describe("machine-scoped workspace API", () => {
  it("forwards the selection signal when listing workspaces", async () => {
    const signal = new AbortController().signal;
    const fetchMock = stubJsonFetch([]);

    await workspacesApi.workspaces("project", "remote", signal);

    expect(fetchCall(fetchMock, 0)[1]?.signal).toBe(signal);
  });

  it("keeps project ids in one encoded route segment when listing workspaces", async () => {
    const fetchMock = stubJsonFetch([]);

    await workspacesApi.workspaces("../p /?", "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote%20a/projects/..%2Fp%20%2F%3F/workspaces");
  });
});

describe("machine-scoped terminal command-run API", () => {
  it("deletes workspaces through the selected machine scope", async () => {
    const fetchMock = stubJsonFetch(commandRun);

    await workspacesApi.deleteWorkspace("p 1", "w/1", "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1");
    expect(init?.method).toBe("DELETE");
  });

  it("creates command runs through the selected machine scope", async () => {
    const fetchMock = stubJsonFetch(commandRun);

    await terminalsApi.runTerminalCommand("core", { workspace, title: "Build", command: "npm test", open: true }, "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/terminal-command-runs");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(requestBody(init))).toEqual({ origin: "core", title: "Build", command: "npm test", metadata: {} });
  });

  it("closes all workspace terminals through the selected machine scope", async () => {
    const fetchMock = stubJsonFetch({ closed: true });

    await terminalsApi.closeWorkspaceTerminals("p 1", "w/1", "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/remote%20a/projects/p%201/workspaces/w%2F1/terminals");
    expect(init?.method).toBe("DELETE");
  });

  it("lists, reads, and cancels command runs through the selected machine scope", async () => {
    const fetchMock = stubSequenceFetch([
      jsonResponse([commandRun]),
      jsonResponse(commandRun),
      jsonResponse(commandRun),
    ]);

    await terminalsApi.listCommandRuns({ projectId: "p 1", workspaceId: "w/1", statuses: ["running"], metadata: { "pi.operation": "workspace.delete" } }, "remote a");
    await terminalsApi.getCommandRun("run 1", "remote a");
    await terminalsApi.cancelCommandRun("run 1", "remote a");

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://pi.example.test/api/machines/remote%20a/terminal-command-runs?projectId=p+1&workspaceId=w%2F1&statuses=running&metadata=%7B%22pi.operation%22%3A%22workspace.delete%22%7D",
      "https://pi.example.test/api/machines/remote%20a/terminal-command-runs/run%201",
      "https://pi.example.test/api/machines/remote%20a/terminal-command-runs/run%201/cancel",
    ]);
    expect(fetchCall(fetchMock, 2)[1]?.method).toBe("POST");
  });

  it("returns undefined for missing command runs in the selected machine scope", async () => {
    const fetchMock = stubResponseFetch(new Response("{}", { status: 404 }));

    await expect(terminalsApi.getCommandRun("missing", "remote-a")).resolves.toBeUndefined();

    expect(fetchCall(fetchMock, 0)[0]).toBe("https://pi.example.test/api/machines/remote-a/terminal-command-runs/missing");
  });
});

describe("workspace file write API", () => {
  it("sends text content with Content-Type text/plain", async () => {
    const fetchMock = stubJsonFetch({ path: "hello.txt", size: 11, modifiedAt: "2026-06-10T00:00:00.000Z", created: true });

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "hello.txt", "hello world");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/local/projects/p%201/workspaces/w%2F1/file?path=hello.txt");
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("content-type")).toBe("text/plain");
  });

  it("sends binary content with Content-Type application/octet-stream", async () => {
    const fetchMock = stubJsonFetch({ path: "image.png", size: 4, modifiedAt: "2026-06-10T00:00:00.000Z", created: true });
    const binary = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "image.png", binary);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/api/machines/local/projects/p%201/workspaces/w%2F1/file?path=image.png");
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
  });

  it("sends createDirs and overwrite query parameters", async () => {
    const fetchMock = stubJsonFetch({ path: "config/new.json", size: 10, modifiedAt: "2026-06-10T00:00:00.000Z", created: true });

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "config/new.json", "{\"a\":1}", { createDirs: false, overwrite: false });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url] = fetchCall(fetchMock, 0);
    expect(url).toContain("createDirs=false");
    expect(url).toContain("overwrite=false");
  });

  it("parses WriteWorkspaceFileResponse correctly", async () => {
    const fetchMock = stubJsonFetch({ path: "output/result.txt", size: 42, modifiedAt: "2026-06-10T12:00:00.000Z", created: true });

    const result = await workspacesApi.writeWorkspaceFile("p 1", "w/1", "output/result.txt", "content");

    expect(fetchMock).toHaveBeenCalledOnce();

    expect(result).toEqual({
      path: "output/result.txt",
      size: 42,
      modifiedAt: "2026-06-10T12:00:00.000Z",
      created: true,
    });
  });

  it("routes through machine prefix for remote machines", async () => {
    const fetchMock = stubJsonFetch({ path: "file.txt", size: 5, modifiedAt: "2026-06-10T00:00:00.000Z", created: false });

    await workspacesApi.writeWorkspaceFile("p 1", "w/1", "file.txt", "data", undefined, "remote a");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url] = fetchCall(fetchMock, 0);
    expect(url).toContain("api/machines/remote%20a/");
  });
});

describe("machine API", () => {
  const remoteMachineJson = {
    id: "remote-lab",
    name: "Remote Lab",
    kind: "remote",
    baseUrl: "https://lab.example.test",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("patches a machine through an encoded application relative path", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = stubJsonFetch(remoteMachineJson);

    await expect(machinesApi.updateMachine("lab/with space", { name: "Remote Lab", requestTimeoutMs: 90_000 }))
      .resolves.toEqual(remoteMachineJson);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchCall(fetchMock, 0);
    expect(url).toBe("https://pi.example.test/nested/pi-webui/api/machines/lab%2Fwith%20space");
    expect(init).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ name: "Remote Lab", requestTimeoutMs: 90_000 }),
    });
  });

  it("forwards one read signal and session response start without installing deadlines", async () => {
    const signal = new AbortController().signal;
    const onResponse = vi.fn();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const fetchMock = stubSequenceFetch([
      jsonResponse([]),
      jsonResponse({ kind: "unavailable" }),
      jsonResponse({ kind: "unavailable" }),
      jsonResponse({ isGitRepo: true, hash: "abc123", files: [] }),
      jsonResponse({ path: "file.ts", staged: false, hash: "abc123", diff: "", truncated: false }),
    ]);

    await sessionsApi.sessions("/repo", "remote-lab", signal, onResponse);
    await memoryApi.snapshot("/repo", "remote-lab", signal);
    await learnedSkillsApi.snapshot("/repo", "remote-lab", signal);
    await gitApi.gitStatus("project 1", "workspace 1", "remote-lab", signal);
    await gitApi.gitDiff("project 1", "workspace 1", { path: "file.ts" }, "remote-lab", signal);

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls.every((call) => call[1]?.signal === signal)).toBe(true);
    expect(onResponse).toHaveBeenCalledTimes(1);
    expect(onResponse.mock.calls[0]?.[0]).toBeInstanceOf(Response);
    expect(timeoutSpy).not.toHaveBeenCalled();
  });
});

function requiredError(value: unknown): Error {
  if (!(value instanceof Error)) throw new Error("Expected an Error rejection");
  return value;
}

type FetchLike = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

type FetchMock = ReturnType<typeof vi.fn<FetchLike>>;

function sessionModelPolicyResponse() {
  return {
    contractVersion: 1,
    policy: {
      mode: "tiered",
      exact: { model: { provider: "openai", id: "gpt-default" }, thinkingLevel: "medium" },
      tier: "advanced",
    },
    session: {
      sessionId: "s-1",
      isStreaming: false,
      isCompacting: false,
      isBashRunning: false,
      pendingMessageCount: 0,
      queuedMessages: [],
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
      modelPolicy: {
        mode: "tiered",
        tier: "advanced",
        resolved: { model: { provider: "openai", id: "gpt-advanced" }, thinkingLevel: "high" },
        ladderValid: true,
      },
    },
  };
}

function stubJsonFetch(value: unknown): FetchMock {
  return stubResponseFetch(jsonResponse(value));
}

function stubSequenceFetch(responses: Response[]): FetchMock {
  const fetchMock = vi.fn<FetchLike>(() => {
    const response = responses.shift();
    if (response === undefined) throw new Error("No fetch response queued");
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubResponseFetch(response: Response): FetchMock {
  const fetchMock = vi.fn<FetchLike>(() => Promise.resolve(response));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function fetchCall(fetchMock: FetchMock, index: number): Parameters<FetchLike> {
  const call = fetchMock.mock.calls[index];
  if (call === undefined) throw new Error(`Missing fetch call ${String(index)}`);
  return call;
}

function toUrl(input: string | URL | Request): URL {
  if (input instanceof URL) return input;
  if (input instanceof Request) return new URL(input.url);
  return new URL(input, "https://pi.example.test");
}

function requestBody(init: RequestInit | undefined): string {
  if (typeof init?.body !== "string") throw new Error("Expected string request body");
  return init.body;
}

function piWebUiConfigResponse(config: PiWebUiConfigValues) {
  return {
    path: "/tmp/pi-webui/config.json",
    exists: true,
    config,
    effectiveConfig: config,
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, agentCommand: false, agentDir: false, agentSessionDir: false },
  };
}

function piWebUiPluginsResponse() {
  return { plugins: [{ id: "info", module: "/pi-webui-plugins/info/plugin.js", source: "test", scope: "local", machineSpecific: false, enabled: true }] };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

function utilityModelSettingsResponse() {
  return {
    contractVersion: 1 as const,
    settings: {
      lightweight: { provider: "openai", id: "gpt-5.6-luna" },
      context: { provider: "openai", id: "org/gpt-5.6-luna/medium" },
    },
    models: [
      { model: { provider: "openai", id: "gpt-5.6-luna" }, name: "Luna" },
      { model: { provider: "openai", id: "org/gpt-5.6-luna/medium" } },
    ],
    slots: {
      lightweight: { valid: true },
      context: { valid: true },
    },
    valid: true,
  };
}

function utilityModelSettingsV2Response() {
  return {
    contractVersion: 2 as const,
    settings: {
      lightweight: { provider: "openai", id: "gpt-5.6-luna", thinkingLevel: "max" },
      context: { provider: "openai", id: "org/gpt-5.6-luna/medium" },
    },
    models: [
      {
        model: { provider: "openai", id: "gpt-5.6-luna" },
        name: "Luna",
        thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      },
    ],
    slots: {
      lightweight: { valid: true },
      context: { valid: true },
    },
    valid: true,
  };
}

function utilityModelSettingsV3Response() {
  return {
    contractVersion: 3 as const,
    settings: {
      lightweight: { provider: "openai", id: "gpt-5.6-luna", thinkingLevel: "max" },
      context: "session",
    },
    models: [
      {
        model: { provider: "openai", id: "gpt-5.6-luna" },
        name: "Luna",
        thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      },
    ],
    slots: {
      lightweight: { valid: true },
      context: { valid: true },
    },
    valid: true,
  };
}

function modelTierSettingsResponse() {
  const model = { provider: "openai", id: "gpt-5.6-luna" };
  const ladder: ModelTierLadder = {
    economy: { model, thinkingLevel: "off" },
    fast: { model, thinkingLevel: "low" },
    standard: { model, thinkingLevel: "medium" },
    advanced: { model, thinkingLevel: "high" },
    capable: { model, thinkingLevel: "xhigh" },
    frontier: { model, thinkingLevel: "max" },
  };
  return {
    contractVersion: 1 as const,
    ladder,
    models: [{ model, name: "Luna", thinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"] }],
    rows: {
      economy: { valid: true },
      fast: { valid: true },
      standard: { valid: true },
      advanced: { valid: true },
      capable: { valid: true },
      frontier: { valid: true },
    },
    valid: true,
  };
}
