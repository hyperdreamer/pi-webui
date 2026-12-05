import { html, type TemplateResult } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionsApi, skillsConfigApi, type Machine, type Project, type SessionInfo, type Workspace } from "../api";
import { SessionLinksController } from "../controllers/sessionLinksController";
import { SkillsConfigDialog } from "./SkillsConfigDialog";
import { initialAppState, type AppState } from "../appState";
import type { ActivityRailDisplayItem } from "../plugins/activityRail";
import { PluginRegistry } from "../plugins/registry";
import type { ActivityRailContext, PluginRuntimeContext, PluginSessionLink, QualifiedActivityRailContribution, QualifiedContributionId } from "../plugins/types";
import { isTemplateResult, templateValueAfterMarker, templateValuesAfterMarker } from "../templateInspection.testSupport";
import { PiWebUiApp } from "./PiWebUiApp";

const project: Project = { id: "project-a", name: "Project A", path: "/work/project-a", createdAt: "now" };
const workspace: Workspace = {
  id: "workspace-a",
  projectId: project.id,
  path: "/work/project-a",
  label: "main",
  isMain: true,
  isGitRepo: true,
  isGitWorktree: false,
};
const remoteMachine: Machine = {
  id: "remote-a",
  name: "Remote A",
  kind: "remote",
  createdAt: "now",
  updatedAt: "now",
};
const dashboardId: QualifiedContributionId = "example:dashboard";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PiWebUiApp activity rail orchestration", () => {
  it("wires the skill and package mutation callbacks to the current Project Manager controller", () => {
    const app = createApp();
    Reflect.set(app, "getBoundingClientRect", () => ({ width: 1200 }));
    setAppState(app, selectedActivityState());
    Reflect.set(app, "skillsConfigDialogOpen", true);
    Reflect.set(app, "pluginsConfigDialogOpen", true);
    Reflect.set(app, "settingsSection", "packages");
    const staleRefresh = vi.fn().mockResolvedValue(undefined);
    Reflect.set(app, "projectManagerSkill", { refresh: staleRefresh });

    const template = app.render();
    const skillsChanged = templateValueAfterMarker(template, ".onSkillsChanged=");
    const packageMutationCallbacks = templateValuesAfterMarker(template, ".onPackageMutationAcknowledged=");
    if (!isVoidCallback(skillsChanged) || packageMutationCallbacks.length !== 2 || !packageMutationCallbacks.every(isVoidCallback)) {
      throw new Error("PiWebUiApp did not render all skill-catalog mutation callbacks");
    }

    const currentRefresh = vi.fn().mockResolvedValue(undefined);
    Reflect.set(app, "projectManagerSkill", { refresh: currentRefresh });
    skillsChanged();
    for (const callback of packageMutationCallbacks) callback();

    expect(staleRefresh).not.toHaveBeenCalled();
    expect(currentRefresh).toHaveBeenCalledTimes(3);
  });

  it("performs one trailing Project Manager catalog read after a successful skills install", async () => {
    vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const listSkills = vi.spyOn(skillsConfigApi, "list").mockResolvedValue({ skills: [] });
    let resolveInstall: ((value: Awaited<ReturnType<typeof skillsConfigApi.install>>) => void) | undefined;
    const pendingInstall = new Promise<Awaited<ReturnType<typeof skillsConfigApi.install>>>((resolve) => { resolveInstall = resolve; });
    const install = vi.spyOn(skillsConfigApi, "install").mockReturnValue(pendingInstall);
    const app = createApp();
    Reflect.set(app, "getBoundingClientRect", () => ({ width: 1200 }));
    const selectedSession: SessionInfo = {
      id: "session-a",
      cwd: workspace.path,
      path: "/sessions/session-a.jsonl",
      created: "now",
      modified: "now",
      messageCount: 0,
      firstMessage: "",
    };
    setAppState(app, { ...selectedActivityState(), selectedSession });
    Reflect.set(app, "skillsConfigDialogOpen", true);
    const connectSelectedFeatures: unknown = Reflect.get(app, "connectSelectedFeatures");
    if (typeof connectSelectedFeatures !== "function") throw new Error("PiWebUiApp selected-feature connection is unavailable");
    connectSelectedFeatures.call(app);

    const controller: unknown = Reflect.get(app, "projectManagerSkill");
    if (!isProjectManagerSkillController(controller)) throw new Error("PiWebUiApp Project Manager controller is unavailable");
    const refresh = vi.spyOn(controller, "refresh");
    await refresh();
    refresh.mockClear();
    const listStart = listSkills.mock.calls.length;

    const callback = templateValueAfterMarker(app.render(), ".onSkillsChanged=");
    if (!isVoidCallback(callback)) throw new Error("PiWebUiApp did not wire the skills mutation callback");
    const dialog = new SkillsConfigDialog();
    dialog.machine = remoteMachine;
    dialog.cwd = workspace.path;
    dialog.skillsApi = skillsConfigApi;
    Reflect.set(dialog, "onSkillsChanged", callback);
    const mutation = callSkillsDialogPromise(dialog, "installSkill", "owner/repo@testing");

    expect(install).toHaveBeenCalledExactlyOnceWith({ cwd: workspace.path, package: "owner/repo@testing", scope: "global" }, remoteMachine.id);
    expect(refresh).not.toHaveBeenCalled();
    expect(listSkills.mock.calls.slice(listStart)).toEqual([]);

    if (resolveInstall === undefined) throw new Error("Skills install response resolver was unavailable");
    resolveInstall({ success: true });
    await mutation;

    expect(refresh).toHaveBeenCalledOnce();
    const trailingCatalogReads = listSkills.mock.calls.slice(listStart).filter(([, , signal]) => signal instanceof AbortSignal);
    expect(trailingCatalogReads).toHaveLength(1);
    expect(trailingCatalogReads[0]).toEqual([workspace.path, remoteMachine.id, expect.any(AbortSignal)]);
  });

  it("opens a visible plugin activity and restores its origin focus after closing", async () => {
    const app = createApp();
    registerActivityPlugin(app);
    setAppState(app, selectedActivityState());
    const restoreFocus = vi.fn();
    const updateComplete = Promise.resolve(true);
    Object.defineProperty(app, "updateComplete", { configurable: true, value: updateComplete });

    expect(activityRailItems(app).map((item) => item.id)).toEqual([dashboardId]);

    openActivityRailItem(app, dashboardId, restoreFocus);
    expect(activeActivityId(app)).toBe(dashboardId);

    closeActivityRailItem(app);
    expect(restoreFocus).not.toHaveBeenCalled();
    await updateComplete;

    expect(restoreFocus).toHaveBeenCalledOnce();
  });

  it("scopes retained activity callbacks to A's instance after B becomes active", () => {
    const app = createApp();
    let closeFromVisible: (() => void) | undefined;
    let closeFromBadge: (() => void) | undefined;
    let closeFromRender: (() => void) | undefined;
    pluginRegistry(app).register({
      id: "example",
      plugin: {
        apiVersion: 1,
        name: "Example activities",
        activate: () => ({
          contributions: {
            activityRailItems: [
              {
                id: "a",
                title: "Activity A",
                icon: html`<svg aria-hidden="true"></svg>`,
                visible: (context) => {
                  closeFromVisible = () => { context.host.close(); };
                  return true;
                },
                badge: (context) => {
                  closeFromBadge = () => { context.host.close(); };
                  return 1;
                },
                render: (context) => {
                  closeFromRender = () => { context.host.close(); };
                  return html`<p>Activity A</p>`;
                },
              },
              {
                id: "b",
                title: "Activity B",
                icon: html`<svg aria-hidden="true"></svg>`,
                render: () => html`<p>Activity B</p>`,
              },
            ],
          },
        }),
      },
    });
    setAppState(app, selectedActivityState());

    openActivityRailItem(app, "example:a", vi.fn());
    activityRailItems(app);
    renderActiveActivity(app);
    if (closeFromVisible === undefined || closeFromBadge === undefined || closeFromRender === undefined) {
      throw new Error("Expected Activity A callbacks to retain host.close");
    }

    closeFromRender();
    expect(activeActivityId(app)).toBeUndefined();

    openActivityRailItem(app, "example:b", vi.fn());
    expect(activeActivityId(app)).toBe("example:b");

    closeFromRender();
    expect(activeActivityId(app)).toBe("example:b");
    closeFromVisible();
    expect(activeActivityId(app)).toBe("example:b");
    closeFromBadge();
    expect(activeActivityId(app)).toBe("example:b");

    openActivityRailItem(app, "example:a", vi.fn());
    expect(activeActivityId(app)).toBe("example:a");
    closeFromRender();
    expect(activeActivityId(app)).toBe("example:a");
  });

  it.each([
    { pluginId: "example", localId: "dashboard", sourcePluginId: undefined, hasGraphRefresh: false },
    { pluginId: "example", localId: "session.graph", sourcePluginId: undefined, hasGraphRefresh: false },
    { pluginId: "session-graph", localId: "other", sourcePluginId: undefined, hasGraphRefresh: false },
    { pluginId: "session-graph", localId: "session.graph", sourcePluginId: "example", hasGraphRefresh: false },
    { pluginId: "session-graph", localId: "session.graph", sourcePluginId: undefined, hasGraphRefresh: true },
    { pluginId: "remote-session-graph", localId: "session.graph", sourcePluginId: "session-graph", hasGraphRefresh: true },
  ])("scopes graph refresh for $pluginId:$localId with source $sourcePluginId", ({ pluginId, localId, sourcePluginId, hasGraphRefresh }) => {
    const app = createApp();
    let renderedContext: ActivityRailContext | undefined;
    pluginRegistry(app).register({
      id: pluginId,
      ...(sourcePluginId === undefined ? {} : { sourcePluginId, machineId: remoteMachine.id }),
      plugin: {
        apiVersion: 1,
        name: "Activity refresh scope",
        activate: () => ({ contributions: { activityRailItems: [{
          id: localId,
          title: "Activity refresh scope",
          icon: html`<span></span>`,
          render: (context) => { renderedContext = context; return html`<p>Activity body</p>`; },
        }] } }),
      },
    });
    setAppState(app, selectedActivityState());
    const contributionId: QualifiedContributionId = `${pluginId}:${localId}`;

    expect("refreshSessionGraph" in createActivityRailContext(app, contributionId).host).toBe(hasGraphRefresh);
    openActivityRailItem(app, contributionId, vi.fn());
    renderActiveActivity(app);

    expect(renderedContext).toBeDefined();
    if (renderedContext === undefined) throw new Error("Expected a rendered activity context");
    expect("refreshSessionGraph" in renderedContext.host).toBe(hasGraphRefresh);
  });

  it("does not expose workspace scope when no workspace is selected", () => {
    const app = createApp();
    setAppState(app, {
      ...initialAppState(),
      selectedMachine: remoteMachine,
      selectedProject: project,
    });

    const context = createActivityRailContext(app);

    expect(context.machine).toEqual({ id: remoteMachine.id, name: remoteMachine.name, kind: remoteMachine.kind });
    expect("workspaceScope" in context).toBe(false);
    expect(Reflect.get(context, "onRefreshMemory")).toEqual(expect.any(Function));
  });

  it("shares one session-links service across runtime, activity contributions, and rerenders", () => {
    const app = createApp();
    let contributionService: ActivityRailContext["sessionLinks"];
    pluginRegistry(app).register({
      id: "example",
      plugin: {
        apiVersion: 1,
        name: "Example",
        activate: () => ({ contributions: { activityRailItems: [{
          id: "dashboard", title: "Dashboard", icon: html`<span></span>`,
          render: (context) => { contributionService = context.sessionLinks; return html`<p>Dashboard</p>`; },
        }] } }),
      },
    });
    setAppState(app, selectedActivityState());
    const runtimeMethod: unknown = Reflect.get(app, "createPluginRuntimeContextForOrigin");
    if (!isRuntimeContextFactory(runtimeMethod)) throw new Error("Missing runtime context factory");
    const runtime = runtimeMethod.call(app, "example", remoteMachine.id);
    const first = createActivityRailContext(app);
    openActivityRailItem(app, dashboardId, vi.fn());
    renderActiveActivity(app);
    setAppState(app, { ...selectedActivityState() });
    const second = createActivityRailContext(app, "example:other");
    renderActiveActivity(app);

    expect(first.sessionLinks).toBeDefined();
    expect(runtime.sessionLinks).toBe(first.sessionLinks);
    expect(contributionService).toBe(first.sessionLinks);
    expect(second.sessionLinks).toBe(first.sessionLinks);
  });

  it.each([[409, "session-mismatch"], [404, "not-found"]] as const)("preserves locator HTTP %i on artifact probe and read", async (status, code) => {
    const app = createApp();
    vi.spyOn(sessionsApi, "links").mockResolvedValue({
      contractVersion: 1, sessionId: "session-1", cwd: "/repo", seq: 1, readRevision: 1, messageCount: 1,
      links: [{ id: "id", target: "/tmp/graph.txt", kind: "file", occurrences: 1, firstOrdinal: { message: 0, part: 0, match: 0 }, lastOrdinal: { message: 0, part: 0, match: 0 }, sessionId: "session-1", source: { kind: "assistant" } }],
      truncated: false, oldestScannedIndex: 0,
    });
    vi.stubGlobal("document", { baseURI: "http://localhost/" });
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: "locator failed" }), { status, headers: { "content-type": "application/json" } }))));
    const controller: unknown = Reflect.get(app, "sessionLinks");
    if (!(controller instanceof SessionLinksController)) throw new Error("Missing session-links controller");
    controller.selected({ machineId: "local", sessionId: "session-1", cwd: "/repo", selectionSeq: 1 });
    await Promise.resolve();
    await Promise.resolve();
    const link = controller.snapshot().links[0];
    if (link === undefined) throw new Error("missing link");
    await expect(controller.probe(link)).resolves.toMatchObject({ ok: false, error: { code } });
    await expect(controller.read(link)).resolves.toMatchObject({ ok: false, error: { code } });
  });

  it.each([
    { bypassCache: false, expectedCache: undefined },
    { bypassCache: true, expectedCache: "no-store" },
  ])("carries file probe options through the app and real API with bypassCache=$bypassCache", async ({ bypassCache, expectedCache }) => {
    const { controller, link } = await selectFileProbeLink();
    const locator = vi.spyOn(sessionsApi, "locator");
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ contractVersion: 1, sessionId: "session/1", cwd: "/repo actual" }))
      .mockResolvedValueOnce(Response.json({
        path: "/tmp/a%20b", content: "progress\n+- done\n", size: 17,
        modifiedAt: "2026-11-24T00:00:00.000Z", sha256: "a".repeat(64), mediaType: "text/plain", truncated: false,
      }));
    vi.stubGlobal("fetch", fetchMock);
    const caller = new AbortController();

    try {
      await expect(controller.probe(link, { maxBytes: 8_192, bypassCache, signal: caller.signal })).resolves.toMatchObject({
        ok: true, link, text: "progress\n+- done\n", bytes: 17, truncated: false, mediaType: "text/plain",
      });

      const operationSignal = locator.mock.calls[0]?.[2];
      expect(operationSignal).toBeInstanceOf(AbortSignal);
      expect(operationSignal?.aborted).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenNthCalledWith(1,
        "http://localhost/api/machines/remote%2Fa/sessions/session%2F1/locator?cwd=%2Frepo+hint",
        expect.objectContaining({ signal: operationSignal }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(2,
        "http://localhost/api/machines/remote%2Fa/session-artifacts/session%2F1?cwd=%2Frepo+actual&path=%2Ftmp%2Fa%2520b&mode=probe&maxBytes=8192",
        expect.objectContaining({ signal: operationSignal }),
      );
      expect(fetchMock.mock.calls[1]?.[1]?.cache).toBe(expectedCache);
    } finally {
      controller.deselected();
    }
  });

  it.each([
    { status: 403, code: "denied", message: "PI WEBUI is not allowed to read this path." },
    { status: 413, code: "too-large", message: "The linked file is larger than the 2 MiB readable limit." },
  ])("preserves file probe $code rejections with bypass enabled", async ({ status, code, message }) => {
    const { controller, link } = await selectFileProbeLink();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ contractVersion: 1, sessionId: "session/1", cwd: "/repo actual" }))
      .mockResolvedValueOnce(Response.json({ error: { code, message } }, { status }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(controller.probe(link, { maxBytes: 8_192, bypassCache: true })).resolves.toMatchObject({
        ok: false, link, text: "", bytes: 0, truncated: false, error: { code, message, status },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[1]?.cache).toBe("no-store");
    } finally {
      controller.deselected();
    }
  });

  it.each([0, 2_097_153])("rejects file probe byte limit %i before requesting with bypass enabled", async (maxBytes) => {
    const { controller, link } = await selectFileProbeLink();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(controller.probe(link, { maxBytes, bypassCache: true })).resolves.toMatchObject({
        ok: false, error: { code: "malformed", message: "The probe byte limit is invalid." },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      controller.deselected();
    }
  });

  it("provides selected-workspace file and terminal helpers to activity contexts", () => {
    const app = createApp();
    setAppState(app, selectedActivityState());

    const context = createActivityRailContext(app);
    const scope = context.workspaceScope;
    if (scope === undefined) throw new Error("Expected an activity workspace scope");

    expect(scope.workspace).toBe(workspace);
    expect(typeof scope.files.readFile).toBe("function");
    expect(typeof scope.files.writeFile).toBe("function");
    expect(typeof scope.files.deleteFile).toBe("function");
    expect(typeof scope.files.moveFile).toBe("function");
    expect(typeof scope.terminal.open).toBe("function");
    expect(typeof scope.terminal.runCommand).toBe("function");
  });

  it("does not open a contribution that safe projection hides", () => {
    const app = createApp();
    registerActivityPlugin(app, () => false);
    setAppState(app, selectedActivityState());

    expect(activityRailItems(app)).toEqual([]);

    openActivityRailItem(app, dashboardId, vi.fn());

    expect(activeActivityId(app)).toBeUndefined();
  });

  it("retains a captured same-target dialog without re-running its tray visibility predicate", () => {
    const app = createApp();
    const visible = vi.fn(() => true);
    registerActivityPlugin(app, visible);
    setAppState(app, selectedActivityState());
    openActivityRailItem(app, dashboardId, vi.fn());
    visible.mockReturnValue(false).mockClear();

    renderActiveActivity(app);
    reconcileActivityRailVisibility(app);

    expect(activeActivityId(app)).toBe(dashboardId);
    expect(visible).not.toHaveBeenCalled();
    expect(activityRailItems(app)).toEqual([]);
  });

  it("closes a captured dialog when a registry entry reuses its ID with a different instance", () => {
    const app = createApp();
    registerActivityPlugin(app);
    setAppState(app, selectedActivityState());
    openActivityRailItem(app, dashboardId, vi.fn());
    const entries = pluginRegistry(app).getActivityRailItems();
    vi.spyOn(pluginRegistry(app), "getActivityRailItems").mockReturnValue(entries.map((entry) => ({ ...entry })));

    reconcileActivityRailVisibility(app);

    expect(activeActivityId(app)).toBeUndefined();
  });

  it("closes an active contribution after its workspace-dependent visibility disappears", () => {
    const app = createApp();
    registerActivityPlugin(app, (context) => context.workspaceScope !== undefined);
    const state = selectedActivityState();
    setAppState(app, state);
    openActivityRailItem(app, dashboardId, vi.fn());
    expect(activeActivityId(app)).toBe(dashboardId);

    setAppState(app, { ...state, selectedWorkspace: undefined });
    reconcileActivityRailVisibility(app);

    expect(activeActivityId(app)).toBeUndefined();
  });

  it("closes the compact rail before activating a plugin activity", () => {
    const app = createApp();
    registerActivityPlugin(app);
    setAppState(app, selectedActivityState());
    setCompactRailOpen(app, true);
    let compactRailOpenAtActivation: boolean | undefined;
    vi.spyOn(app, "requestUpdate").mockImplementation((name) => {
      if (name === "activeActivityRailId") compactRailOpenAtActivation = compactRailOpen(app);
    });

    openActivityRailItem(app, dashboardId, vi.fn());

    expect(compactRailOpenAtActivation).toBe(false);
    expect(compactRailOpen(app)).toBe(false);
    expect(activeActivityId(app)).toBe(dashboardId);
  });

  it("renders the context-bar launcher for the compact 761–1180px layout", () => {
    const app = createApp();
    setMobileNavigationLayout(app, false);
    setDesktopActivityRailLayout(app, false);

    const compactContextBar = renderContextBar(app);
    expect(compactContextBar).not.toBeNull();
    if (compactContextBar === null) throw new Error("Expected an app context bar outside the desktop rail layout");
    expect(templateValueAfterMarker(compactContextBar, ".activityRailOpen=")).toBe(false);
    toggleActivityRailFromContextBar(compactContextBar)();
    expect(compactRailOpen(app)).toBe(true);

    setDesktopActivityRailLayout(app, true);
    expect(renderContextBar(app)).toBeNull();
  });

  it("closes the compact rail after the desktop dock returns", () => {
    const app = createApp();
    setCompactRailOpen(app, true);
    setDesktopActivityRailLayout(app, true);

    reconcileActivityRailVisibility(app);

    expect(compactRailOpen(app)).toBe(false);
  });

  it("keeps global shortcuts out of an open compact rail or activity dialog", () => {
    const app = createApp();
    const handleShortcut = replaceKeyboardHandler(app);

    setCompactRailOpen(app, true);
    dispatchGlobalKeyDown(app);
    expect(handleShortcut).not.toHaveBeenCalled();
    expect(isChatObscured(app)).toBe(true);

    setCompactRailOpen(app, false);
    setActiveActivityId(app, dashboardId);
    dispatchGlobalKeyDown(app);
    expect(handleShortcut).not.toHaveBeenCalled();
    expect(isChatObscured(app)).toBe(true);
  });
});

type ActivityRailItems = (this: PiWebUiApp) => ActivityRailDisplayItem[];
interface ActiveActivityRailItem {
  activity: QualifiedActivityRailContribution;
  context: ActivityRailContext;
}
type ActiveActivityRailItemResolver = (this: PiWebUiApp) => ActiveActivityRailItem | undefined;

type CreateActivityRailContext = (this: PiWebUiApp, contributionId: QualifiedContributionId) => ActivityRailContext;
type OpenActivityRailItem = (this: PiWebUiApp, id: QualifiedContributionId, restoreFocus: () => void) => void;
type UpdatedHook = (this: PiWebUiApp) => void;
type RenderContextBar = (this: PiWebUiApp) => TemplateResult | null;
type IsChatObscured = (this: PiWebUiApp) => boolean;
type GlobalKeyDownHandler = (event: Event) => void;

function selectedActivityState(): AppState {
  return {
    ...initialAppState(),
    selectedMachine: remoteMachine,
    selectedProject: project,
    selectedWorkspace: workspace,
  };
}

function createApp(): PiWebUiApp {
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  vi.stubGlobal("window", {
    location: { search: "" },
    localStorage: storage,
    sessionStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setInterval: () => 1,
    clearInterval: () => undefined,
    setTimeout: () => 1,
    clearTimeout: () => undefined,
  });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  return new PiWebUiApp();
}

async function selectFileProbeLink(): Promise<{ controller: SessionLinksController; link: PluginSessionLink }> {
  const app = createApp();
  vi.stubGlobal("document", { baseURI: "http://localhost/" });
  vi.spyOn(sessionsApi, "links").mockResolvedValue({
    contractVersion: 1, sessionId: "session/1", cwd: "/repo hint", seq: 1, readRevision: 1, messageCount: 1,
    links: [{
      id: "file\u0000file://localhost/tmp/a%20b", target: "file://localhost/tmp/a%20b", kind: "file", occurrences: 1,
      firstOrdinal: { message: 0, part: 0, match: 0 }, lastOrdinal: { message: 0, part: 0, match: 0 },
      sessionId: "session/1", source: { kind: "assistant" },
    }],
    truncated: false, oldestScannedIndex: 0,
  });
  const controller: unknown = Reflect.get(app, "sessionLinks");
  if (!(controller instanceof SessionLinksController)) throw new Error("Missing session-links controller");
  controller.selected({ machineId: "remote/a", sessionId: "session/1", cwd: "/repo hint", selectionSeq: 1 });
  await Promise.resolve();
  await Promise.resolve();
  const link = controller.snapshot().links[0];
  if (link === undefined) throw new Error("Expected an authoritative file link");
  return { controller, link };
}

function registerActivityPlugin(
  app: PiWebUiApp,
  visible: (context: ActivityRailContext) => boolean = () => true,
): void {
  pluginRegistry(app).register({
    id: "example",
    plugin: {
      apiVersion: 1,
      name: "Example dashboard",
      activate: () => ({
        contributions: {
          activityRailItems: [{
            id: "dashboard",
            title: "Example dashboard",
            icon: html`<svg aria-hidden="true"></svg>`,
            visible,
            render: () => html`<p>Dashboard</p>`,
          }],
        },
      }),
    },
  });
}

function pluginRegistry(app: PiWebUiApp): PluginRegistry {
  const value: unknown = Reflect.get(app, "plugins");
  if (!(value instanceof PluginRegistry)) throw new Error("PiWebUiApp plugin registry is unavailable");
  return value;
}

function setAppState(app: PiWebUiApp, state: AppState): void {
  if (!Reflect.set(app, "state", state)) throw new Error("Could not set PiWebUiApp state");
}

function activityRailItems(app: PiWebUiApp): ActivityRailDisplayItem[] {
  const method: unknown = Reflect.get(app, "activityRailItems");
  if (!isActivityRailItems(method)) throw new Error("PiWebUiApp.activityRailItems is not callable");
  return method.call(app);
}

function activeActivityRailItem(app: PiWebUiApp): ActiveActivityRailItem {
  const method: unknown = Reflect.get(app, "activeActivityRailItem");
  if (!isActiveActivityRailItemResolver(method)) throw new Error("PiWebUiApp.activeActivityRailItem is not callable");
  const active = method.call(app);
  if (active === undefined) throw new Error("PiWebUiApp has no active activity");
  return active;
}

function renderActiveActivity(app: PiWebUiApp): void {
  const active = activeActivityRailItem(app);
  active.activity.render(active.context);
}

async function callSkillsDialogPromise(dialog: SkillsConfigDialog, methodName: string, ...args: readonly unknown[]): Promise<void> {
  const method: unknown = Reflect.get(dialog, methodName);
  if (typeof method !== "function") throw new Error(`SkillsConfigDialog.${methodName} is not callable`);
  const result: unknown = method.call(dialog, ...args);
  if (!(result instanceof Promise)) throw new Error(`SkillsConfigDialog.${methodName} did not return a promise`);
  await result;
}

function isProjectManagerSkillController(value: unknown): value is { refresh: () => Promise<void> } {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "refresh") === "function";
}

function isRuntimeContextFactory(value: unknown): value is (this: PiWebUiApp, origin: string, machineId: string) => PluginRuntimeContext {
  return typeof value === "function";
}

function createActivityRailContext(app: PiWebUiApp, contributionId = dashboardId): ActivityRailContext {
  const method: unknown = Reflect.get(app, "createActivityRailContext");
  if (!isCreateActivityRailContext(method)) throw new Error("PiWebUiApp.createActivityRailContext is not callable");
  return method.call(app, contributionId);
}

function openActivityRailItem(app: PiWebUiApp, id: QualifiedContributionId, restoreFocus: () => void): void {
  const method: unknown = Reflect.get(app, "openActivityRailItem");
  if (!isOpenActivityRailItem(method)) throw new Error("PiWebUiApp.openActivityRailItem is not callable");
  method.call(app, id, restoreFocus);
}

function closeActivityRailItem(app: PiWebUiApp): void {
  activeActivityRailItem(app).context.host.close();
}

function activeActivityId(app: PiWebUiApp): QualifiedContributionId | undefined {
  const value: unknown = Reflect.get(app, "activeActivityRailId");
  if (value === undefined) return undefined;
  if (!isQualifiedContributionId(value)) throw new Error("PiWebUiApp active activity id is invalid");
  return value;
}

function setActiveActivityId(app: PiWebUiApp, id: QualifiedContributionId): void {
  if (!Reflect.set(app, "activeActivityRailId", id)) throw new Error("Could not set PiWebUiApp active activity id");
}

function setCompactRailOpen(app: PiWebUiApp, open: boolean): void {
  if (!Reflect.set(app, "compactRailOpen", open)) throw new Error("Could not set PiWebUiApp compact rail state");
}

function compactRailOpen(app: PiWebUiApp): boolean {
  const value: unknown = Reflect.get(app, "compactRailOpen");
  if (typeof value !== "boolean") throw new Error("PiWebUiApp compact rail state is invalid");
  return value;
}

function reconcileActivityRailVisibility(app: PiWebUiApp): void {
  const updated: unknown = Reflect.get(app, "updated");
  if (!isUpdatedHook(updated)) throw new Error("PiWebUiApp.updated is not callable");
  updated.call(app);
}

function setMobileNavigationLayout(app: PiWebUiApp, mobile: boolean): void {
  setAppShellBoolean(app, "isMobileNavigationLayout", mobile);
}

function setDesktopActivityRailLayout(app: PiWebUiApp, desktop: boolean): void {
  setAppShellBoolean(app, "isDesktopActivityRailLayout", desktop);
}

function setAppShellBoolean(app: PiWebUiApp, key: "isMobileNavigationLayout" | "isDesktopActivityRailLayout", value: boolean): void {
  const appShell: unknown = Reflect.get(app, "appShell");
  if (typeof appShell !== "object" || appShell === null || !Reflect.set(appShell, key, value)) {
    throw new Error(`Could not set PiWebUiApp app-shell ${key}`);
  }
}

function renderContextBar(app: PiWebUiApp): TemplateResult | null {
  const method: unknown = Reflect.get(app, "renderContextBar");
  if (!isRenderContextBar(method)) throw new Error("PiWebUiApp.renderContextBar is not callable");
  const rendered = method.call(app);
  if (rendered !== null && !isTemplateResult(rendered)) throw new Error("PiWebUiApp context bar did not return a template");
  return rendered;
}

function toggleActivityRailFromContextBar(template: TemplateResult): () => void {
  const value = templateValueAfterMarker(template, ".onToggleActivityRail=");
  if (!isVoidCallback(value)) throw new Error("PiWebUiApp context bar toggle callback is unavailable");
  return value;
}

function replaceKeyboardHandler(app: PiWebUiApp) {
  const keyboard: unknown = Reflect.get(app, "keyboard");
  if (typeof keyboard !== "object" || keyboard === null || typeof Reflect.get(keyboard, "handle") !== "function") {
    throw new Error("PiWebUiApp keyboard dispatcher is unavailable");
  }
  const handle = vi.fn(() => false);
  if (!Reflect.set(keyboard, "handle", handle)) throw new Error("Could not replace PiWebUiApp keyboard dispatcher");
  return handle;
}

function dispatchGlobalKeyDown(app: PiWebUiApp): void {
  const handler: unknown = Reflect.get(app, "onKeyDown");
  if (!isGlobalKeyDownHandler(handler)) throw new Error("PiWebUiApp global keydown handler is unavailable");
  handler.call(app, new Event("keydown"));
}

function isChatObscured(app: PiWebUiApp): boolean {
  const method: unknown = Reflect.get(app, "isChatObscured");
  if (!isChatObscuredMethod(method)) throw new Error("PiWebUiApp.isChatObscured is not callable");
  return method.call(app);
}

function isQualifiedContributionId(value: unknown): value is QualifiedContributionId {
  return typeof value === "string" && value.includes(":");
}

function isVoidCallback(value: unknown): value is () => void {
  return typeof value === "function";
}

function isActivityRailItems(value: unknown): value is ActivityRailItems {
  return typeof value === "function";
}

function isActiveActivityRailItemResolver(value: unknown): value is ActiveActivityRailItemResolver {
  return typeof value === "function";
}

function isCreateActivityRailContext(value: unknown): value is CreateActivityRailContext {
  return typeof value === "function";
}

function isOpenActivityRailItem(value: unknown): value is OpenActivityRailItem {
  return typeof value === "function";
}

function isUpdatedHook(value: unknown): value is UpdatedHook {
  return typeof value === "function";
}

function isRenderContextBar(value: unknown): value is RenderContextBar {
  return typeof value === "function";
}

function isGlobalKeyDownHandler(value: unknown): value is GlobalKeyDownHandler {
  return typeof value === "function";
}

function isChatObscuredMethod(value: unknown): value is IsChatObscured {
  return typeof value === "function";
}

describe("activity rail element registration", () => {
  it("registers the activity-rail custom element when the app module loads", () => {
    // The app shell renders <activity-rail>; if PiWebUiApp imports the component
    // in a type-only position, the module is elided, the element is never defined,
    // and the browser renders an unknown tag with zero width, removing the whole
    // rail instead of only a plugin item.
    expect(customElements.get("activity-rail")).toBeDefined();
    expect(PiWebUiApp).toBeDefined();
  });
});
