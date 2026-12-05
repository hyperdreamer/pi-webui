import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRef } from "../../../shared/apiTypes";
import { FEDERATED_HTTP_ROUTES, FEDERATED_WEBSOCKET_ROUTES, SESSION_TREE_NAVIGATION_PROXY_TIMEOUT_MS, type FederatedHttpRouteSpec } from "../../../shared/federatedRoutes";
import { resolveAppUrl } from "../appUrl";
import { activityApi, configApi, filesApi, gitApi, learnedSkillsApi, memoryApi, modelTiersApi, modelsConfigApi, piPackagePluginsApi, piPackagesApi, piWebUiApi, pluginsApi, projectsApi, recentProjectsApi, sessionsApi, skillsConfigApi, terminalsApi, utilityModelsApi, workspacesApi } from "./clients";
import { FEDERATED_ROUTE_SCENARIOS, GATEWAY_ADDRESSED_METHODS, MACHINE_SCOPED_CLIENT_APIS, type Fixture, type ScenarioTable } from "./federatedRouteScenarios.testSupport";
import { globalSessionEvents, realtimeEvents, sessionEvents, terminalSocket } from "./sockets";
import { workspaceImagePreviewUrl } from "./urls";
import { workspaceTasksApi } from "./workspaceTasksApi";

const machineId = "remote-a";
const workspacePath = "/repo";
const session = { id: "s 1", cwd: workspacePath };
const pinResponseBody = {
  id: "s 1",
  path: "/repo/session.jsonl",
  cwd: "/repo",
  created: "2026-10-22T00:00:00.000Z",
  modified: "2026-10-22T00:00:00.000Z",
  messageCount: 0,
  firstMessage: "",
  pinned: true,
};
const unpinResponseBody = { ...pinResponseBody, pinned: false };
const pinnedSessionResponseBodies: Readonly<Record<string, unknown>> = {
  "sessionsApi.pin": pinResponseBody,
  "sessionsApi.unpin": unpinResponseBody,
  "sessionsApi.skillResources": {
    sessionId: "s 1",
    runtimeGeneration: 0,
    runtimeStatus: "absent",
    ready: false,
    skills: [],
  },
};

beforeEach(() => {
  vi.stubGlobal("document", { baseURI: "https://pi.example.test/" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("federated route contract", () => {
  it("allowlists active-session model policy inspection, mutation, and remember routes", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.includes("/model-policy"))).toEqual([
      { method: "GET", path: "/sessions/:sessionId/model-policy" },
      { method: "PUT", path: "/sessions/:sessionId/model-policy" },
      { method: "POST", path: "/sessions/:sessionId/model-policy/remember" },
    ]);
  });

  it("allowlists notification HTTP routes without adding a notification WebSocket", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.includes("notifications"))).toEqual([
      { method: "GET", path: "/sessions/notifications" },
      { method: "GET", path: "/sessions/:sessionId/notifications" },
      { method: "POST", path: "/sessions/:sessionId/notifications/dismiss" },
      { method: "POST", path: "/sessions/:sessionId/notifications/dismiss-all" },
    ]);
    expect(FEDERATED_WEBSOCKET_ROUTES.some((path) => path.includes("notifications"))).toBe(false);
  });

  it("allowlists the recent-project history routes without adding a socket", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.includes("recent"))).toEqual([
      { method: "GET", path: "/recent-projects" },
      { method: "POST", path: "/projects/:projectId/recent" },
      { method: "DELETE", path: "/recent-projects/:entryId" },
    ]);
    expect(FEDERATED_WEBSOCKET_ROUTES.some((path) => path.includes("recent"))).toBe(false);
  });

  it("allowlists daemon-authoritative unread HTTP routes on the existing global socket", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.includes("unread"))).toEqual([
      { method: "GET", path: "/sessions/unread" },
      { method: "POST", path: "/sessions/:sessionId/unread/acknowledge" },
    ]);
    expect(FEDERATED_WEBSOCKET_ROUTES.some((path) => path.includes("unread"))).toBe(false);
  });

  it("allowlists full and dynamic system information routes", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.startsWith("/pi-webui/system-"))).toEqual([
      { method: "GET", path: "/pi-webui/system-info" },
      { method: "GET", path: "/pi-webui/system-metrics" },
    ]);
  });

  it("allowlists session tree navigation with a long model-operation timeout and no new WebSocket", () => {
    expect(FEDERATED_HTTP_ROUTES.find((route) => route.path === "/sessions/:sessionId/tree/navigate")).toEqual({
      method: "POST",
      path: "/sessions/:sessionId/tree/navigate",
      timeoutMs: SESSION_TREE_NAVIGATION_PROXY_TIMEOUT_MS,
    });
    expect(SESSION_TREE_NAVIGATION_PROXY_TIMEOUT_MS).toBe(5 * 60_000);
    expect(FEDERATED_WEBSOCKET_ROUTES.some((path) => path.includes("tree"))).toBe(false);
  });

  it("allowlists per-message edit and fork actions with tree-operation timeouts", () => {
    expect(FEDERATED_HTTP_ROUTES.filter((route) => route.path.includes("/messages/"))).toEqual([
      { method: "POST", path: "/sessions/:sessionId/messages/edit-from-here", timeoutMs: SESSION_TREE_NAVIGATION_PROXY_TIMEOUT_MS },
      { method: "POST", path: "/sessions/:sessionId/messages/fork", timeoutMs: SESSION_TREE_NAVIGATION_PROXY_TIMEOUT_MS },
    ]);
  });

  it("allowlists daemon session link and locator reads", () => {
    expect(FEDERATED_HTTP_ROUTES).toEqual(expect.arrayContaining([
      { method: "GET", path: "/sessions/:sessionId/links" },
      { method: "GET", path: "/sessions/:sessionId/locator" },
    ]));
  });

  it("allowlists read-only full-history exports for remote machines", () => {
    expect(FEDERATED_HTTP_ROUTES.find((route) => route.path === "/sessions/:sessionId/export")).toEqual({
      method: "GET",
      path: "/sessions/:sessionId/export",
    });
  });

  it("allowlists read-only memory snapshots for remote machines", () => {
    expect(FEDERATED_HTTP_ROUTES).toContainEqual({ method: "GET", path: "/agent-memory/snapshot" });
  });

  it("allowlists read-only learned-skill snapshots for remote machines", () => {
    expect(FEDERATED_HTTP_ROUTES).toContainEqual({ method: "GET", path: "/agent-skills/snapshot" });
  });

  it("runs a declared scenario through a frozen namespace and checks the observed request", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    let invocations = 0;
    const testApi = {
      pin: (session: SessionRef, machineId = "local") => {
        invocations += 1;
        return sessionsApi.pin(session, machineId);
      },
    };
    const testScenarios = {
      pin: [{
        kind: "machine",
        route: { method: "POST", path: "/sessions/:sessionId/pin" },
        args: (m: string) => [session, m],
      }],
    } as const satisfies ScenarioTable<typeof testApi>;

    await runFederatedRouteScenarios({
      apis: { sessionsApi: testApi },
      scenarios: { sessionsApi: testScenarios },
      gatewayAddresses: {},
      machineId,
    });

    expect(invocations).toBe(1);
    expect(Object.isFrozen(testApi)).toBe(true);

    const mismatchedScenarios = {
      pin: [{
        kind: "machine",
        route: { method: "POST", path: "/sessions/:sessionId/archive" },
        args: (m: string) => [session, m],
      }],
    } as const satisfies ScenarioTable<typeof testApi>;

    await expect(runFederatedRouteScenarios({
      apis: { sessionsApi: testApi },
      scenarios: { sessionsApi: mismatchedScenarios },
      gatewayAddresses: {},
      machineId,
    })).rejects.toThrow('[federation sessionsApi.pin#1] strict path mismatch: observed=POST /sessions/s%201/pin; declared=POST /sessions/:sessionId/archive; matchingPatterns=["POST /sessions/:sessionId/pin"]');
  });

  it("rejects a declaration that loses specificity to a literal allowlisted route", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const testApi = {
      archiveMany: (sessions: readonly SessionRef[], machineId = "local") => sessionsApi.archiveMany(sessions, machineId),
    };
    const testScenarios = {
      archiveMany: [{
        kind: "machine",
        route: { method: "POST", path: "/sessions/:sessionId/archive" },
        args: (m: string) => [[session], m],
      }],
    } as const satisfies ScenarioTable<typeof testApi>;

    await expect(runFederatedRouteScenarios({
      apis: { sessionsApi: testApi },
      scenarios: { sessionsApi: testScenarios },
      gatewayAddresses: {},
      machineId,
    })).rejects.toThrow('[federation sessionsApi.archiveMany#1] declared route is not most-specific: observed=POST /sessions/bulk/archive; declared=POST /sessions/:sessionId/archive; mostSpecific=POST /sessions/bulk/archive; matchingPatterns=["POST /sessions/bulk/archive","POST /sessions/:sessionId/archive"]');
  });

  it("rejects an empty fixture list before invoking its method", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    let invocations = 0;
    const testApi = {
      pin: (session: SessionRef, machineId = "local") => {
        invocations += 1;
        return sessionsApi.pin(session, machineId);
      },
    };
    const testScenarios = {
      pin: [{
        kind: "machine",
        route: { method: "POST", path: "/sessions/:sessionId/pin" },
        args: (m: string) => [session, m],
      }],
    } as const satisfies ScenarioTable<typeof testApi>;
    Reflect.set(testScenarios, "pin", []);

    await expect(runFederatedRouteScenarios({
      apis: { sessionsApi: testApi },
      scenarios: { sessionsApi: testScenarios },
      gatewayAddresses: {},
      machineId,
    })).rejects.toThrow("[federation sessionsApi.pin] empty fixture list: expected>=1 observed=0");
    expect(invocations).toBe(0);
  });

  it("runs the staged PI WEBUI client API scenarios through the sequential runner", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    expect(MACHINE_SCOPED_CLIENT_APIS.piWebUiApi).toBe(piWebUiApi);

    await runFederatedRouteScenarios({
      apis: MACHINE_SCOPED_CLIENT_APIS,
      scenarios: FEDERATED_ROUTE_SCENARIOS,
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });
  });

  it("resolves staged PI WEBUI client calls within the application root of a nested deployment", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = vi.fn<FetchLike>(() => Promise.resolve(jsonResponse({})));
    vi.stubGlobal("fetch", fetchMock);

    await Promise.all([
      piWebUiApi.piWebUiRuntime().catch(() => undefined),
      piWebUiApi.piWebUiStatus(machineId).catch(() => undefined),
      piWebUiApi.checkForUpdates(machineId).catch(() => undefined),
      piWebUiApi.systemInfo(machineId).catch(() => undefined),
      piWebUiApi.systemMetrics(machineId).catch(() => undefined),
    ]);

    expect(fetchMock.mock.calls.map(([url]) => toUrl(url).toString())).toEqual([
      "https://pi.example.test/nested/pi-webui/api/pi-webui/runtime",
      "https://pi.example.test/nested/pi-webui/api/machines/remote-a/pi-webui/status",
      "https://pi.example.test/nested/pi-webui/api/machines/remote-a/pi-webui/status?refresh=1",
      "https://pi.example.test/nested/pi-webui/api/machines/remote-a/pi-webui/system-info",
      "https://pi.example.test/nested/pi-webui/api/machines/remote-a/pi-webui/system-metrics",
    ]);
  });

  it("runs the staged sessions client API scenarios through the sequential runner", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    expect(MACHINE_SCOPED_CLIENT_APIS.sessionsApi).toBe(sessionsApi);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.sessionsApi)).toHaveLength(65);

    await runFederatedRouteScenarios({
      apis: { sessionsApi: MACHINE_SCOPED_CLIENT_APIS.sessionsApi },
      scenarios: { sessionsApi: FEDERATED_ROUTE_SCENARIOS.sessionsApi },
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });
  });

  it("resolves a staged session call within the application root of a nested deployment", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });
    const fetchMock = vi.fn<FetchLike>(() => Promise.resolve(jsonResponse({})));
    vi.stubGlobal("fetch", fetchMock);

    await sessionsApi.reorder(session, {
      cwd: workspacePath,
      scope: { kind: "root", cwd: workspacePath },
      pinned: false,
      catalogCwds: [workspacePath],
      orderedSessions: [session],
    }, machineId).catch(() => undefined);

    expect(fetchMock.mock.calls.map(([url]) => toUrl(url).toString())).toEqual([
      `https://pi.example.test/nested/pi-webui/api/machines/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(session.id)}/reorder`,
    ]);
  });

  it("runs the staged workspace and project client API scenarios through the sequential runner", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    expect(MACHINE_SCOPED_CLIENT_APIS.projectsApi).toBe(projectsApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.workspacesApi).toBe(workspacesApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.terminalsApi).toBe(terminalsApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.filesApi).toBe(filesApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.gitApi).toBe(gitApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.activityApi).toBe(activityApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.workspaceTasksApi).toBe(workspaceTasksApi);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.projectsApi)).toHaveLength(9);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.workspacesApi)).toHaveLength(7);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.terminalsApi)).toHaveLength(9);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.gitApi)).toHaveLength(2);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.activityApi)).toHaveLength(1);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.workspaceTasksApi)).toHaveLength(5);
    // Both file rows are separate route shapes behind one method; count fixtures, not method keys,
    // so a dropped branch fails here instead of passing on a nonempty table.
    expect(FEDERATED_ROUTE_SCENARIOS.filesApi.files.map((fixture) => `${fixture.route.method} ${fixture.route.path}`)).toEqual([
      "GET /files",
      "GET /projects/:projectId/workspaces/:workspaceId/files",
    ]);
    const routeRowCount = [
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.projectsApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.workspacesApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.terminalsApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.filesApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.gitApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.activityApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.workspaceTasksApi),
    ].reduce((total, fixtures) => total + fixtures.length, 0);
    expect(routeRowCount).toBe(35);

    await runFederatedRouteScenarios({
      apis: {
        projectsApi: MACHINE_SCOPED_CLIENT_APIS.projectsApi,
        workspacesApi: MACHINE_SCOPED_CLIENT_APIS.workspacesApi,
        terminalsApi: MACHINE_SCOPED_CLIENT_APIS.terminalsApi,
        filesApi: MACHINE_SCOPED_CLIENT_APIS.filesApi,
        gitApi: MACHINE_SCOPED_CLIENT_APIS.gitApi,
        activityApi: MACHINE_SCOPED_CLIENT_APIS.activityApi,
        workspaceTasksApi: MACHINE_SCOPED_CLIENT_APIS.workspaceTasksApi,
      },
      scenarios: {
        projectsApi: FEDERATED_ROUTE_SCENARIOS.projectsApi,
        workspacesApi: FEDERATED_ROUTE_SCENARIOS.workspacesApi,
        terminalsApi: FEDERATED_ROUTE_SCENARIOS.terminalsApi,
        filesApi: FEDERATED_ROUTE_SCENARIOS.filesApi,
        gitApi: FEDERATED_ROUTE_SCENARIOS.gitApi,
        activityApi: FEDERATED_ROUTE_SCENARIOS.activityApi,
        workspaceTasksApi: FEDERATED_ROUTE_SCENARIOS.workspaceTasksApi,
      },
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });

    // One transport per declared row: a row the runner skipped, or a method that stopped issuing a
    // request, changes this count instead of passing on the table's own shape.
    expect(vi.mocked(fetch).mock.calls).toHaveLength(35);
  });

  it("runs the staged configuration client API scenarios through the sequential runner", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    expect(MACHINE_SCOPED_CLIENT_APIS.configApi).toBe(configApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.modelsConfigApi).toBe(modelsConfigApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.modelTiersApi).toBe(modelTiersApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.utilityModelsApi).toBe(utilityModelsApi);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.configApi)).toHaveLength(2);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.modelsConfigApi)).toHaveLength(5);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.modelTiersApi)).toHaveLength(2);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.utilityModelsApi)).toHaveLength(2);
    const routeRowCount = [
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.configApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.modelsConfigApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.modelTiersApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.utilityModelsApi),
    ].reduce((total, fixtures) => total + fixtures.length, 0);
    expect(routeRowCount).toBe(11);

    await runFederatedRouteScenarios({
      apis: {
        configApi: MACHINE_SCOPED_CLIENT_APIS.configApi,
        modelsConfigApi: MACHINE_SCOPED_CLIENT_APIS.modelsConfigApi,
        modelTiersApi: MACHINE_SCOPED_CLIENT_APIS.modelTiersApi,
        utilityModelsApi: MACHINE_SCOPED_CLIENT_APIS.utilityModelsApi,
      },
      scenarios: {
        configApi: FEDERATED_ROUTE_SCENARIOS.configApi,
        modelsConfigApi: FEDERATED_ROUTE_SCENARIOS.modelsConfigApi,
        modelTiersApi: FEDERATED_ROUTE_SCENARIOS.modelTiersApi,
        utilityModelsApi: FEDERATED_ROUTE_SCENARIOS.utilityModelsApi,
      },
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });

    // One transport per declared row: a row the runner skipped, or a method that stopped issuing a
    // request, changes this count instead of passing on the table's own shape.
    expect(vi.mocked(fetch).mock.calls).toHaveLength(11);
  });

  it("runs the remaining staged client API scenarios through the sequential runner", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    expect(MACHINE_SCOPED_CLIENT_APIS.skillsConfigApi).toBe(skillsConfigApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.piPackagesApi).toBe(piPackagesApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.piPackagePluginsApi).toBe(piPackagePluginsApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.memoryApi).toBe(memoryApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.learnedSkillsApi).toBe(learnedSkillsApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.pluginsApi).toBe(pluginsApi);
    expect(MACHINE_SCOPED_CLIENT_APIS.recentProjectsApi).toBe(recentProjectsApi);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.skillsConfigApi)).toHaveLength(6);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.piPackagesApi)).toHaveLength(4);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.piPackagePluginsApi)).toHaveLength(2);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.memoryApi)).toHaveLength(1);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.learnedSkillsApi)).toHaveLength(1);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.pluginsApi)).toHaveLength(1);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS.recentProjectsApi)).toHaveLength(3);
    const routeRowCount = [
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.skillsConfigApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.piPackagesApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.piPackagePluginsApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.memoryApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.learnedSkillsApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.pluginsApi),
      ...Object.values(FEDERATED_ROUTE_SCENARIOS.recentProjectsApi),
    ].reduce((total, fixtures) => total + fixtures.length, 0);
    expect(routeRowCount).toBe(18);

    await runFederatedRouteScenarios({
      apis: {
        skillsConfigApi: MACHINE_SCOPED_CLIENT_APIS.skillsConfigApi,
        piPackagesApi: MACHINE_SCOPED_CLIENT_APIS.piPackagesApi,
        piPackagePluginsApi: MACHINE_SCOPED_CLIENT_APIS.piPackagePluginsApi,
        memoryApi: MACHINE_SCOPED_CLIENT_APIS.memoryApi,
        learnedSkillsApi: MACHINE_SCOPED_CLIENT_APIS.learnedSkillsApi,
        pluginsApi: MACHINE_SCOPED_CLIENT_APIS.pluginsApi,
        recentProjectsApi: MACHINE_SCOPED_CLIENT_APIS.recentProjectsApi,
      },
      scenarios: {
        skillsConfigApi: FEDERATED_ROUTE_SCENARIOS.skillsConfigApi,
        piPackagesApi: FEDERATED_ROUTE_SCENARIOS.piPackagesApi,
        piPackagePluginsApi: FEDERATED_ROUTE_SCENARIOS.piPackagePluginsApi,
        memoryApi: FEDERATED_ROUTE_SCENARIOS.memoryApi,
        learnedSkillsApi: FEDERATED_ROUTE_SCENARIOS.learnedSkillsApi,
        pluginsApi: FEDERATED_ROUTE_SCENARIOS.pluginsApi,
        recentProjectsApi: FEDERATED_ROUTE_SCENARIOS.recentProjectsApi,
      },
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });

    // One transport per declared row: a row the runner skipped, or a method that stopped issuing a
    // request, changes this count instead of passing on the table's own shape.
    expect(vi.mocked(fetch).mock.calls).toHaveLength(18);
  });

  it("declares the complete twenty-module client API inventory", () => {
    const inventoryModules = [
      "sessionsApi",
      "projectsApi",
      "workspacesApi",
      "terminalsApi",
      "filesApi",
      "gitApi",
      "activityApi",
      "piWebUiApi",
      "configApi",
      "modelsConfigApi",
      "modelTiersApi",
      "utilityModelsApi",
      "skillsConfigApi",
      "piPackagesApi",
      "piPackagePluginsApi",
      "memoryApi",
      "learnedSkillsApi",
      "pluginsApi",
      "recentProjectsApi",
      "workspaceTasksApi",
    ] as const;

    expect(Object.keys(MACHINE_SCOPED_CLIENT_APIS)).toEqual(inventoryModules);
    expect(Object.keys(FEDERATED_ROUTE_SCENARIOS)).toEqual(inventoryModules);
    // The gateway exception is a single declared method, not a mirror of the machine inventory: a
    // module that merely names no gateway method must stay absent instead of mapping to an empty list.
    expect(GATEWAY_ADDRESSED_METHODS).toEqual({ piWebUiApi: ["piWebUiRuntime"] });
  });

  it("matches route patterns by strict segments without collapsing or decoding", () => {
    const pattern = "/sessions/:sessionId/pin";
    expect(strictPathMatches("/sessions/s%201/pin", pattern)).toBe(true);
    expect(strictPathMatches("/sessions/s%2F1/pin", pattern)).toBe(true);
    expect(strictPathMatches("//sessions/s%201/pin", pattern)).toBe(false);
    expect(strictPathMatches("/sessions//s%201/pin", pattern)).toBe(false);
    expect(strictPathMatches("/sessions/s%201/pin/", pattern)).toBe(false);
    expect(strictPathMatches("/sessions//pin", pattern)).toBe(false);
  });

  it("covers machine-scoped client HTTP calls with remote proxy routes", async () => {
    vi.stubEnv("BASE_URL", "./");
    vi.stubGlobal("document", { baseURI: "https://pi.example.test/nested/pi-webui/" });

    await runFederatedRouteScenarios({
      apis: MACHINE_SCOPED_CLIENT_APIS,
      scenarios: FEDERATED_ROUTE_SCENARIOS,
      gatewayAddresses: GATEWAY_ADDRESSED_METHODS,
      machineId,
    });

    // One transport per declared row for the complete registry: a row the runner skipped, or a
    // method that stopped issuing a request, changes this count instead of passing on the tables'
    // own shape. The row total itself is counted from the registry, so this pins execution rather
    // than restating a literal.
    const registryRowCount = scenarioRegistryRowCount(FEDERATED_ROUTE_SCENARIOS);
    expect(registryRowCount).toBe(134);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(registryRowCount);

    const observedRoutes = uniqueHttpRoutes(
      vi.mocked(fetch).mock.calls
        .filter((call) => hasMachineAddressSegment(toUrl(call[0]).pathname))
        .map((call) => fetchCallToRoute(call, machineId)),
    );
    const unmatched = observedRoutes.filter((route) => !matchesHttpRoute(route, FEDERATED_HTTP_ROUTES));

    expect(unmatched).toEqual([]);

    // The image preview is a direct browser URL rather than a fixture fetch, so its route is
    // asserted against the allowlist separately after fixture processing.
    const imagePreviewRoute = routeFromMachineUrl("GET", workspaceImagePreviewUrl("p 1", "w 1", "diagram.svg", { machineId, modifiedAt: "2026-05-25T00:00:00.000Z" }), machineId);

    expect(matchesHttpRoute(imagePreviewRoute, FEDERATED_HTTP_ROUTES)).toBe(true);
  });

  it("covers machine-scoped client WebSocket calls with remote proxy routes", () => {
    const webSocketUrls: string[] = [];
    function FakeWebSocket(url: string): void {
      webSocketUrls.push(url);
    }
    vi.stubGlobal("WebSocket", FakeWebSocket);

    sessionEvents(session, machineId);
    globalSessionEvents(machineId);
    realtimeEvents(machineId);
    terminalSocket("p 1", "w 1", "t 1", { cols: 120, rows: 40 }, machineId);

    const observedPaths = uniqueStrings(webSocketUrls.map((url) => routeFromMachineUrl("GET", url, machineId).path));
    const unmatched = observedPaths.filter((path) => !FEDERATED_WEBSOCKET_ROUTES.some((route) => pathMatchesPattern(path, route)));

    expect(unmatched).toEqual([]);
  });
});

type FetchLike = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

type AnyFixture = Fixture<(...args: unknown[]) => unknown>;
type AnyMachineFixture = Extract<AnyFixture, { readonly kind: "machine" }>;
type AnyGatewayFixture = Extract<AnyFixture, { readonly kind: "gateway" }>;
type AnyScenarioTable = Readonly<Record<string, readonly AnyFixture[]>>;

interface FederatedRouteScenarioRun {
  readonly apis: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly scenarios: Readonly<Record<string, AnyScenarioTable>>;
  readonly gatewayAddresses: Readonly<Record<string, readonly string[]>>;
  readonly machineId: string;
}

interface CapturedFailure {
  readonly name: string;
  readonly message: string;
}

interface ObservedHttpRoute {
  method: string;
  path: string;
}

async function runFederatedRouteScenarios(run: FederatedRouteScenarioRun): Promise<void> {
  let activeFixtureIdentity = "";
  const fetchMock = vi.fn<FetchLike>(() =>
    Promise.resolve(jsonResponse(pinnedSessionResponseBodies[activeFixtureIdentity] ?? {})),
  );
  vi.stubGlobal("fetch", fetchMock);

  const apiEntries = Object.entries(run.apis);
  for (const [, api] of apiEntries) {
    Object.freeze(api);
  }
  assertNamespacesFrozenBeforeBuilders(apiEntries, run.scenarios);

  for (const [moduleKey, table] of Object.entries(run.scenarios)) {
    const api = run.apis[moduleKey];
    if (api === undefined) throw new Error(`[federation ${moduleKey}] missing staged API namespace`);
    const gatewayMethods = run.gatewayAddresses[moduleKey];
    for (const [methodKey, fixtures] of tableRows(table)) {
      if (fixtures.length === 0) {
        expect.fail(`[federation ${moduleKey}.${methodKey}] empty fixture list: expected>=1 observed=0`);
      }
      const member = methodAt(api, methodKey);
      for (const [index, fixture] of fixtures.entries()) {
        const label = `[federation ${moduleKey}.${methodKey}#${String(index + 1)}]`;
        const expectedKind = gatewayMethods?.includes(methodKey) === true ? "gateway" : "machine";
        const declared = declaredRouteLabel(fixture);
        expect(
          fixture.kind,
          `${label} gateway identity mismatch: expected=${expectedKind} observed=${fixture.kind}; declared=${declared}`,
        ).toBe(expectedKind);
        if (typeof member !== "function") {
          expect.fail(`${label} assigned method is not callable: expected=function observed=${typeof member}; declared=${declared}`);
        }

        // Phase 0: build the argument tuple without allowing any transport.
        const phase0Baseline = fetchMock.mock.calls.length;
        let builderFailure: CapturedFailure | undefined;
        let invocationArguments: unknown[] = [];
        try {
          invocationArguments = fixture.args(run.machineId);
        } catch (error) {
          builderFailure = captureFailure(error);
        }
        const phase0Count = fetchMock.mock.calls.length - phase0Baseline;
        if (phase0Count !== 0) {
          expect.fail(`${label} requests while building arguments: expected=0 observed=${String(phase0Count)}; declared=${declared}`);
        }
        if (builderFailure !== undefined) {
          expect.fail(`${label} argument builder threw (namespace frozen=${String(Object.isFrozen(api))}): ${builderFailure.name}: ${builderFailure.message}; declared=${declared}`);
        }

        // Phase 1: invoke the assigned member once with the built tuple and observe transport.
        activeFixtureIdentity = `${moduleKey}.${methodKey}`;
        const phase1Baseline = fetchMock.mock.calls.length;
        let outcome = "resolved";
        let invocationValue: unknown;
        try {
          const result: unknown = Reflect.apply(member, api, invocationArguments);
          invocationValue = await result;
        } catch (error) {
          const failure = captureFailure(error);
          outcome = `rejected(${failure.name}: ${failure.message})`;
        }
        const phase1Calls = fetchMock.mock.calls.slice(phase1Baseline);
        const observedCalls = phase1Calls.map(formatObservedCall);
        const soleCall = phase1Calls[0];
        if (phase1Calls.length !== 1 || soleCall === undefined) {
          expect.fail(`${label} fetch count mismatch: expected=1 observed=${String(phase1Calls.length)}; declared=${declared}; observedCalls=${JSON.stringify(observedCalls)}; outcome=${outcome}`);
        }

        if (fixture.kind === "gateway") {
          assertGatewayRequest(label, fixture, soleCall);
        } else {
          assertMachineRequest(label, fixture, soleCall, run.machineId);
        }
        const pinnedResponse = pinnedSessionResponseBodies[`${moduleKey}.${methodKey}`];
        if (pinnedResponse !== undefined) {
          expect(invocationValue, `${label} pinned session response mismatch: declared=${declared}`).toEqual(pinnedResponse);
        }
      }
    }
  }
}

function assertNamespacesFrozenBeforeBuilders(
  apiEntries: readonly (readonly [string, Readonly<Record<string, unknown>>])[],
  scenarios: Readonly<Record<string, AnyScenarioTable>>,
): void {
  for (const [moduleKey, api] of apiEntries) {
    const [firstRow] = tableRows(scenarios[moduleKey] ?? {});
    if (firstRow === undefined) continue;
    const [methodKey, fixtures] = firstRow;
    const [firstFixture] = fixtures;
    if (firstFixture === undefined) continue;
    const declared = declaredRouteLabel(firstFixture);
    expect(
      Object.isFrozen(api),
      `[federation ${moduleKey}.${methodKey}#1] namespace freeze failed: expected=true observed=${String(Object.isFrozen(api))}; declared=${declared}`,
    ).toBe(true);
  }
}

// Mapped-type iteration loses the correlation between each method key and that key's own fixture list;
// this is the runtime recovery point for the key/fixture pairing, in table declaration order.
function tableRows(table: AnyScenarioTable): readonly (readonly [string, readonly AnyFixture[]])[] {
  return Object.entries(table);
}

// The same iteration cannot carry the assigned method's own signature; the captured member stays untyped
// and the invocation site rebuilds the argument list from the key's fixture tuple.
function methodAt(api: Readonly<Record<string, unknown>>, key: string): unknown {
  return api[key];
}

function declaredRouteLabel(fixture: AnyFixture): string {
  return fixture.kind === "gateway"
    ? `GET ${resolveAppUrl(fixture.endpoint)}`
    : `${fixture.route.method} ${fixture.route.path}`;
}

function captureFailure(value: unknown): CapturedFailure {
  return value instanceof Error
    ? { name: value.name, message: value.message }
    : { name: "NonError", message: String(value) };
}

function observedHttpMethod(input: string | URL | Request, init?: RequestInit): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (input instanceof Request) return input.method.toUpperCase();
  return "GET";
}

function formatObservedCall(call: Parameters<FetchLike>): string {
  return `${observedHttpMethod(call[0], call[1])} ${toUrl(call[0]).toString()}`;
}

function assertMachineRequest(label: string, fixture: AnyMachineFixture, call: Parameters<FetchLike>, machineId: string): void {
  const [input, init] = call;
  const observedMethod = observedHttpMethod(input, init);
  const observedUrl = toUrl(input);
  const declared = `${fixture.route.method} ${fixture.route.path}`;
  const expectedPrefix = resolveAppUrl(`api/machines/${encodeURIComponent(machineId)}`);
  const expectedBase = new URL(expectedPrefix);
  if (observedUrl.origin !== expectedBase.origin || !observedUrl.pathname.startsWith(`${expectedBase.pathname}/`)) {
    expect.fail(`${label} machine URL mismatch: expectedPrefix=${expectedPrefix}/ observed=${observedUrl.toString()}; declared=${declared}`);
  }
  const observedPath = observedUrl.pathname.slice(expectedBase.pathname.length);
  const observedRequest = `${observedMethod} ${observedPath}`;
  expect(
    observedMethod,
    `${label} HTTP method mismatch: expected=${fixture.route.method} observed=${observedMethod}; declared=${declared}; observedRequest=${observedRequest}`,
  ).toBe(fixture.route.method);
  assertMostSpecificRoute(label, fixture.route, observedMethod, observedPath, observedRequest);
}

function assertMostSpecificRoute(
  label: string,
  declaredRoute: AnyMachineFixture["route"],
  observedMethod: string,
  observedPath: string,
  observedRequest: string,
): void {
  const declared = `${declaredRoute.method} ${declaredRoute.path}`;
  const candidates = FEDERATED_HTTP_ROUTES.filter((spec) => spec.method === observedMethod && strictPathMatches(observedPath, spec.path));
  const matchingPatterns = JSON.stringify(candidates.map(formatRouteSpec));
  // Path name the declaration promised must match before specificity is meaningful; an unrelated but
  // allowlisted endpoint is a strict path mismatch, not a declaration that lost to a more specific one.
  if (candidates.length === 0 || !strictPathMatches(observedPath, declaredRoute.path)) {
    expect.fail(`${label} strict path mismatch: observed=${observedRequest}; declared=${declared}; matchingPatterns=${matchingPatterns}`);
  }
  const fewestParameters = Math.min(...candidates.map(countRouteParameters));
  const mostSpecific = candidates.filter((spec) => countRouteParameters(spec) === fewestParameters);
  if (mostSpecific.length > 1) {
    expect.fail(`${label} ambiguous most-specific route: observed=${observedRequest}; declared=${declared}; tiedPatterns=${JSON.stringify(mostSpecific.map(formatRouteSpec))}; matchingPatterns=${matchingPatterns}`);
  }
  const [winner] = mostSpecific;
  if (winner === undefined) {
    expect.fail(`${label} strict path mismatch: observed=${observedRequest}; declared=${declared}; matchingPatterns=${matchingPatterns}`);
  }
  if (winner.method !== declaredRoute.method || winner.path !== declaredRoute.path) {
    expect.fail(`${label} declared route is not most-specific: observed=${observedRequest}; declared=${declared}; mostSpecific=${formatRouteSpec(winner)}; matchingPatterns=${matchingPatterns}`);
  }
}

function assertGatewayRequest(label: string, fixture: AnyGatewayFixture, call: Parameters<FetchLike>): void {
  const [input, init] = call;
  const observedMethod = observedHttpMethod(input, init);
  const observedUrl = toUrl(input);
  const resolvedEndpoint = resolveAppUrl(fixture.endpoint);
  const declared = `GET ${resolvedEndpoint}`;
  const observedRequest = `${observedMethod} ${observedUrl.toString()}`;
  expect(
    observedMethod,
    `${label} HTTP method mismatch: expected=GET observed=${observedMethod}; declared=${declared}; observedRequest=${observedRequest}`,
  ).toBe("GET");
  expect(
    hasMachineAddressSegment(observedUrl.pathname),
    `${label} gateway request is machine-addressed: observed=${observedRequest}; declared=${declared}`,
  ).toBe(false);
  expect(
    observedUrl.toString(),
    `${label} gateway URL mismatch: expected=${resolvedEndpoint} observed=${observedUrl.toString()}; declared=${declared}`,
  ).toBe(resolvedEndpoint);
}

function hasMachineAddressSegment(pathname: string): boolean {
  const segments = pathname.split("/");
  return segments.some((segment, index) => segment === "api" && segments[index + 1] === "machines");
}

function formatRouteSpec(spec: FederatedHttpRouteSpec): string {
  return `${spec.method} ${spec.path}`;
}

function countRouteParameters(spec: FederatedHttpRouteSpec): number {
  return spec.path.split("/").filter((segment) => segment.startsWith(":")).length;
}

function strictPathMatches(observedPath: string, pattern: string): boolean {
  const observedSegments = observedPath.split("/");
  const patternSegments = pattern.split("/");
  if (observedSegments.length !== patternSegments.length) return false;
  return patternSegments.every((segment, index) => {
    const observedSegment = observedSegments[index];
    if (observedSegment === undefined) return false;
    if (segment.startsWith(":")) return observedSegment !== "";
    return segment === observedSegment;
  });
}

function fetchCallToRoute(call: Parameters<FetchLike>, scopedMachineId: string): ObservedHttpRoute {
  const [url, init] = call;
  return routeFromMachineUrl((init?.method ?? "GET").toUpperCase(), url, scopedMachineId);
}

function routeFromMachineUrl(method: string, input: string | URL | Request, scopedMachineId: string): ObservedHttpRoute {
  const url = toUrl(input);
  const prefix = `/api/machines/${encodeURIComponent(scopedMachineId)}`;
  const prefixIndex = url.pathname.lastIndexOf(prefix);
  if (prefixIndex === -1) throw new Error(`Expected machine-scoped URL, got ${url.pathname}`);
  return { method, path: url.pathname.slice(prefixIndex + prefix.length) || "/" };
}

function toUrl(input: string | URL | Request): URL {
  if (input instanceof URL) return input;
  if (input instanceof Request) return new URL(input.url);
  return new URL(input, "https://pi.example.test");
}

function matchesHttpRoute(route: ObservedHttpRoute, specs: readonly FederatedHttpRouteSpec[]): boolean {
  return specs.some((spec) => spec.method === route.method && pathMatchesPattern(route.path, spec.path));
}

function pathMatchesPattern(path: string, pattern: string): boolean {
  const pathSegments = path.split("/").filter((segment) => segment !== "");
  const patternSegments = pattern.split("/").filter((segment) => segment !== "");
  return pathSegments.length === patternSegments.length
    && patternSegments.every((segment, index) => segment.startsWith(":") || segment === pathSegments[index]);
}

function uniqueHttpRoutes(routes: ObservedHttpRoute[]): ObservedHttpRoute[] {
  const seen = new Set<string>();
  return routes.filter((route) => {
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function scenarioRowCount(table: AnyScenarioTable): number {
  return Object.values(table).reduce((total, fixtures) => total + fixtures.length, 0);
}

function scenarioRegistryRowCount(registry: Readonly<Record<string, AnyScenarioTable>>): number {
  return Object.values(registry).reduce((total, table) => total + scenarioRowCount(table), 0);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}
