// @vitest-environment jsdom

import { LitElement, html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import { api, sessionsApi, skillsConfigApi, type SessionInfo, type SessionSkillResourcesResponse, type SkillsResponse } from "../api";
import { SessionController } from "../controllers/sessionController";
import { SessionLinksController } from "../controllers/sessionLinksController";
import type { ActivityRailContext, PiWebUiPlugin, PluginSessionLinkSnapshot } from "../plugins/types";
import graphPlugin from "../../../../pi-webui-plugins/session-graph/pi-webui-plugin";
import { BUILD_U } from "../../../../pi-webui-plugins/session-graph/graphFixtures.testSupport";
import { PluginRegistry } from "../plugins/registry";

vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
const { PiWebUiApp } = await import("./PiWebUiApp");
const { ActivityRail } = await import("./ActivityRail");
const { AppContextBar } = await import("./appShell/AppContextBar");
const { PluginActivityDialog } = await import("./PluginActivityDialog");
type PiWebUiAppElement = InstanceType<typeof PiWebUiApp>;
type ActivityRailElement = InstanceType<typeof ActivityRail>;
type AppContextBarElement = InstanceType<typeof AppContextBar>;
type PluginActivityDialogElement = InstanceType<typeof PluginActivityDialog>;

const dialogPrototype = HTMLDialogElement.prototype;
const originalShowModal = Object.getOwnPropertyDescriptor(dialogPrototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(dialogPrototype, "close");
const originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
let mountedApp: PiWebUiAppElement | undefined;

function restoreDialogMethod(name: "showModal" | "close", descriptor: PropertyDescriptor | undefined): void {
  if (descriptor === undefined) Reflect.deleteProperty(dialogPrototype, name);
  else Object.defineProperty(dialogPrototype, name, descriptor);
}

function compactMediaQuery(matches = false): MediaQueryList {
  return {
    matches,
    media: "(min-width: 1181px)",
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
}

beforeEach(() => {
  Object.defineProperty(dialogPrototype, "showModal", {
    configurable: true,
    writable: true,
    value: function (this: HTMLDialogElement): void { this.open = true; },
  });
  Object.defineProperty(dialogPrototype, "close", {
    configurable: true,
    writable: true,
    value: function (this: HTMLDialogElement): void { this.open = false; },
  });
});

afterEach(async () => {
  document.body.replaceChildren();
  await mountedApp?.updateComplete;
  await Promise.resolve();
  mountedApp = undefined;
  restoreDialogMethod("showModal", originalShowModal);
  restoreDialogMethod("close", originalClose);
  if (originalVisibilityState === undefined) Reflect.deleteProperty(document, "visibilityState");
  else Object.defineProperty(document, "visibilityState", originalVisibilityState);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (typeof window.matchMedia !== "function") Reflect.deleteProperty(window, "matchMedia");
});

describe("PiWebUiApp compact activity focus restoration", () => {
  it("returns focus to the connected compact launcher after a drawer plugin dialog closes", async () => {
    vi.stubGlobal("matchMedia", () => compactMediaQuery());
    const app = new PiWebUiApp();
    registerActivityPlugin(app);
    setAppState(app, initialAppState());
    setCompactActivityRailLayout(app);
    mountWithoutAppSideEffects(app);
    await app.updateComplete;

    const contextBar = appContextBar(app);
    await contextBar.updateComplete;
    const launcher = activityRailLauncher(contextBar);
    launcher.focus();
    expect(contextBar.shadowRoot?.activeElement).toBe(launcher);

    launcher.click();
    await app.updateComplete;
    const rail = activityRail(app);
    await rail.updateComplete;
    const drawerPluginSource = drawerPluginButton(rail);

    drawerPluginSource.click();
    await app.updateComplete;
    await rail.updateComplete;

    expect(drawerPluginSource.isConnected).toBe(false);
    const dialog = pluginActivityDialog(app);
    await dialog.updateComplete;
    const nativeDialog = dialog.shadowRoot?.querySelector<HTMLDialogElement>("dialog.plugin-activity-backdrop");
    const dialogClose = dialog.shadowRoot?.querySelector<HTMLButtonElement>(".plugin-activity-close");
    if (nativeDialog === null || nativeDialog === undefined || dialogClose === null || dialogClose === undefined) {
      throw new Error("Expected the active plugin dialog and its close control");
    }
    expect(nativeDialog.open).toBe(true);
    expect(dialog.shadowRoot?.activeElement).toBe(dialogClose);

    dialogClose.click();
    await app.updateComplete;
    await Promise.resolve();

    expect(launcher.isConnected).toBe(true);
    expect(contextBar.shadowRoot?.activeElement).toBe(launcher);
  });

  it("returns focus to the connected compact launcher when the compact drawer is closed standalone", async () => {
    vi.stubGlobal("matchMedia", () => compactMediaQuery());
    const app = new PiWebUiApp();
    registerActivityPlugin(app);
    setAppState(app, initialAppState());
    setCompactActivityRailLayout(app);
    mountWithoutAppSideEffects(app);
    await app.updateComplete;

    const contextBar = appContextBar(app);
    await contextBar.updateComplete;
    const launcher = activityRailLauncher(contextBar);
    launcher.focus();
    expect(contextBar.shadowRoot?.activeElement).toBe(launcher);

    launcher.click();
    await app.updateComplete;
    const rail = activityRail(app);
    await rail.updateComplete;

    const drawerClose = rail.shadowRoot?.querySelector<HTMLButtonElement>(".compact-rail-close");
    if (drawerClose === null || drawerClose === undefined) throw new Error("Expected compact drawer close button");
    drawerClose.click();
    await app.updateComplete;
    await Promise.resolve();

    expect(launcher.isConnected).toBe(true);
    expect(contextBar.shadowRoot?.activeElement).toBe(launcher);
  });

  it("renders the compact activity rail overlay outside the navigation panel so mobile layout cannot hide it", async () => {
    vi.stubGlobal("matchMedia", () => compactMediaQuery());
    const app = new PiWebUiApp();
    registerActivityPlugin(app);
    setAppState(app, initialAppState());
    setMobileActivityRailLayout(app);
    mountWithoutAppSideEffects(app);
    await app.updateComplete;

    const contextBar = appContextBar(app);
    await contextBar.updateComplete;
    const launcher = activityRailLauncher(contextBar);

    launcher.click();
    await app.updateComplete;

    const rail = activityRail(app);
    await rail.updateComplete;
    const backdrop = rail.shadowRoot?.querySelector<HTMLElement>(".compact-rail-backdrop");
    expect(backdrop).not.toBeNull();
    const navPanel = app.renderRoot.querySelector("#navigation-panel");
    expect(navPanel?.contains(rail)).toBe(false);
  });
});

describe("PiWebUiApp host-owned session graph", () => {
  it.each(["scan-budget", "journal-overflow"] as const)("passes the controller's exact %s source projection into the mounted graph", async (reason) => {
    const { app, links, catalog } = await mountGraphHost(reason);
    expect(catalog).toHaveBeenCalledOnce();
    expect(catalog).toHaveBeenCalledWith("/work/project", "local", expect.any(AbortSignal));
    const rail = activityRail(app);
    expect(rail.pluginItems.find((item) => item.id === "session-graph:session.graph")?.badge).toBeDefined();

    drawerPluginButton(rail).click();
    await settleHost(app);
    const dialog = pluginActivityDialog(app);
    const graph = graphElement(dialog);
    const projection = dialog.context.sessionGraphResolution;
    expect(projection).toMatchObject({ status: "ready", sourceSnapshot: { status: "incomplete", incompleteReason: reason } });
    const controller: unknown = Reflect.get(app, "sessionGraphAvailability");
    if (typeof controller !== "object" || controller === null) throw new Error("Missing host graph controller");
    const snapshot: unknown = Reflect.get(controller, "snapshot");
    if (typeof snapshot !== "function") throw new Error("Missing graph snapshot");
    expect(projection).toBe(Reflect.apply(snapshot, controller, []));
    expect(graph.shadowRoot?.querySelector("pre")?.textContent).toBe(BUILD_U);
    expect(graph.shadowRoot?.textContent).toContain(reason);
    expect(links.read).toHaveBeenCalledOnce();
  });

  it("keeps the graph connected through same-target skill pending, failed, and negative refreshes", async () => {
    const { app, catalog, links } = await mountGraphHost();
    const rail = activityRail(app);
    drawerPluginButton(rail).click();
    await settleHost(app);
    const dialog = pluginActivityDialog(app);
    const graph = graphElement(dialog);
    const pending = deferred<SkillsResponse>();
    catalog.mockReturnValueOnce(pending.promise);

    documentVisibility("visible");
    await settleHost(app);
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(rail.pluginItems).toEqual([]);
    expect(graph.isConnected).toBe(true);
    expect(graphElement(pluginActivityDialog(app))).toBe(graph);
    pending.reject(new Error("catalog unavailable"));
    await settleHost(app);
    expect(graph.isConnected).toBe(true);

    catalog.mockResolvedValue({ skills: [] });
    const pendingResources = deferred<SessionSkillResourcesResponse>();
    const resources = vi.spyOn(sessionsApi, "skillResources").mockReturnValueOnce(pendingResources.promise);
    documentVisibility("visible");
    await settleHost(app);
    expect(resources).toHaveBeenCalledOnce();
    expect(graph.isConnected).toBe(true);
    pendingResources.reject(new Error("runtime resources unavailable"));
    await settleHost(app);
    expect(graphElement(pluginActivityDialog(app))).toBe(graph);

    resources.mockResolvedValue({ sessionId: graphSession.id, runtimeGeneration: 0, runtimeStatus: "absent", ready: false, skills: [] });
    documentVisibility("visible");
    await settleHost(app);
    expect(dialog.context.state).toHaveProperty("projectManagerSkillInstalled", false);
    expect(rail.pluginItems).toEqual([]);
    expect(graph.isConnected).toBe(true);
    expect(graphElement(pluginActivityDialog(app))).toBe(graph);

    const refresh = graph.shadowRoot?.querySelector<HTMLButtonElement>("[data-refresh]");
    if (refresh === null || refresh === undefined) throw new Error("Missing graph Refresh button");
    refresh.click();
    await settleHost(app);
    expect(links.refresh).toHaveBeenCalledOnce();
    expect(links.read).toHaveBeenLastCalledWith(expect.any(Object), expect.objectContaining({ bypassCache: true }));
    dialog.shadowRoot?.querySelector<HTMLButtonElement>(".plugin-activity-close")?.click();
    await settleHost(app);
    expect(rail.shadowRoot?.activeElement).toBe(rail.shadowRoot?.querySelector(".settings-button"));
  });

  it("polls with either owner and retires graph work when the document or dialog is hidden", async () => {
    vi.useFakeTimers();
    const { app, catalog, links } = await mountGraphHost();
    await vi.advanceTimersByTimeAsync(30_000);
    await settleHost(app);
    expect(links.read).toHaveBeenCalledTimes(2);
    drawerPluginButton(activityRail(app)).click();
    await settleHost(app);
    catalog.mockResolvedValue({ skills: [] });
    vi.spyOn(sessionsApi, "skillResources").mockResolvedValue({ sessionId: graphSession.id, runtimeGeneration: 0, runtimeStatus: "absent", ready: false, skills: [] });
    documentVisibility("visible");
    await settleHost(app);
    const readsWithDialog = links.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    await settleHost(app);
    expect(links.read).toHaveBeenCalledTimes(readsWithDialog + 1);
    documentVisibility("hidden");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(links.read).toHaveBeenCalledTimes(readsWithDialog + 1);
    documentVisibility("visible");
    await settleHost(app);
    expect(links.read).toHaveBeenCalledTimes(readsWithDialog + 2);
    pluginActivityDialog(app).shadowRoot?.querySelector<HTMLButtonElement>(".plugin-activity-close")?.click();
    await settleHost(app);
    const readsAfterClose = links.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(links.read).toHaveBeenCalledTimes(readsAfterClose);
  });

  it.each(["machine", "project", "workspace", "path", "session", "archive"] as const)("clears the prior skill projection synchronously when %s changes", async (change) => {
    const { app, catalog } = await mountGraphHost();
    expect(activityContext(app).state).toHaveProperty("projectManagerSkillInstalled", true);
    catalog.mockImplementation(() => new Promise(() => undefined));
    const changes = {
      machine: { selectedMachine: { id: "remote", name: "Remote", kind: "remote" as const, createdAt: "now", updatedAt: "now" } },
      project: { selectedProject: { ...graphProject, id: "other-project" } },
      workspace: { selectedWorkspace: { ...graphWorkspace, id: "other-workspace" } },
      path: { selectedWorkspace: { ...graphWorkspace, path: "/other" } },
      session: { selectedSession: { ...graphSession, id: "other-session" } },
      archive: { selectedSession: { ...graphSession, archived: true } },
    };
    // Keep navigation I/O outside this selected-feature boundary.
    for (const method of ["synchronizeFileNavigation", "handleWorkspaceChange", "handleMachineChange"]) stubMethod(app, method);
    updateAppState(app, changes[change]);
    expect(activityContext(app).state).toHaveProperty("projectManagerSkillInstalled", undefined);
    await settleHost(app);
  });

  it("coalesces visible-document refreshes for the latest target and aborts on disconnect", async () => {
    const { app, catalog, links } = await mountGraphHost();
    const pending = deferred<SkillsResponse>();
    catalog.mockReturnValueOnce(pending.promise);
    documentVisibility("hidden");
    expect(catalog).toHaveBeenCalledTimes(1);
    documentVisibility("visible");
    documentVisibility("visible");
    documentVisibility("visible");
    expect(catalog).toHaveBeenCalledTimes(2);
    pending.resolve({ skills: [] });
    await settleHost(app);
    expect(catalog).toHaveBeenCalledTimes(3);

    const disconnectPending = deferred<SkillsResponse>();
    catalog.mockReturnValueOnce(disconnectPending.promise);
    documentVisibility("visible");
    const signal = catalog.mock.calls.at(-1)?.[2];
    app.remove();
    expect(signal?.aborted).toBe(true);
    const reads = links.read.mock.calls.length;
    disconnectPending.resolve(installedProjectManager());
    documentVisibility("visible");
    await settleHost(app);
    expect(catalog).toHaveBeenCalledTimes(4);
    expect(links.read).toHaveBeenCalledTimes(reads);
    expect(activityContext(app).state).toHaveProperty("projectManagerSkillInstalled", undefined);
  });

  it("aborts an in-flight graph read on disconnect and ignores its late result", async () => {
    const { app, links } = await mountGraphHost();
    const pending = deferred<Awaited<ReturnType<SessionLinksController["read"]>>>();
    links.read.mockReturnValueOnce(pending.promise);
    // Refresh comes from a captured dialog context.
    drawerPluginButton(activityRail(app)).click();
    await settleHost(app);
    const dialogRefresh = pluginActivityDialog(app).context.host.refreshSessionGraph;
    if (dialogRefresh === undefined) throw new Error("Missing host graph refresh");
    const refreshing = dialogRefresh();
    await settleHost(app);
    const readCall = links.read.mock.calls.at(-1);
    const signal = readCall?.[1]?.signal;
    const link = readCall?.[0];
    if (link === undefined) throw new Error("Expected graph read");
    expect(signal?.aborted).toBe(false);
    app.remove();
    expect(signal?.aborted).toBe(true);
    pending.resolve({ ok: false, link, error: { code: "unavailable", message: "late failure" } });
    await refreshing;
    expect(activityContext(app).sessionGraphResolution).toEqual({ status: "idle" });
  });

  it("retries active resources through the production selected-session readiness callback", async () => {
    const { app, catalog } = await mountGraphHost();
    catalog.mockResolvedValue({ skills: [] });
    const resources = vi.spyOn(sessionsApi, "skillResources").mockResolvedValue({ sessionId: graphSession.id, runtimeGeneration: 1, runtimeStatus: "discovering", ready: false, skills: [] });
    documentVisibility("visible");
    await settleHost(app);
    expect(activityRail(app).pluginItems).toEqual([]);
    resources.mockResolvedValue({ sessionId: graphSession.id, runtimeGeneration: 1, runtimeStatus: "ready", ready: true, skills: [{ name: "project-manager", filePath: "/tmp/pm/SKILL.md", sourceInfo: { scope: "temporary", source: "extension:pm" } }] });
    const sessions: unknown = Reflect.get(app, "sessions");
    if (!(sessions instanceof SessionController)) throw new Error("Missing session controller");
    vi.spyOn(api, "messages").mockResolvedValue({ messages: [], start: 0, total: 0 });
    vi.spyOn(api, "status").mockResolvedValue({
      sessionId: graphSession.id, isStreaming: false, isCompacting: false, isBashRunning: false,
      pendingMessageCount: 0, queuedMessages: [], tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
    });
    vi.spyOn(api, "streamSnapshot").mockResolvedValue({ seq: 0, partial: null });
    vi.spyOn(api, "extensionEntries").mockResolvedValue({ entries: [], seq: 0, readRevision: 1 });
    const notifications: unknown = Reflect.get(app, "notifications");
    stubMethod(notifications, "refreshSelectedSession", Promise.resolve());
    await sessions.refreshSelectedSession();
    await settleHost(app);
    expect(resources).toHaveBeenCalledTimes(2);
    expect(activityContext(app).state).toHaveProperty("projectManagerSkillInstalled", true);
  });

  it.each(["machine", "project", "workspace", "path", "session", "archive", "unload"] as const)("closes a captured dialog after %s changes and focuses desktop Settings", async (change) => {
    const { app } = await mountGraphHost();
    const rail = activityRail(app);
    drawerPluginButton(rail).click();
    await settleHost(app);
    const graph = graphElement(pluginActivityDialog(app));
    const state = graphHostState();
    if (change === "machine") state.selectedMachine = { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" };
    if (change === "project") state.selectedProject = { ...graphProject, id: "other" };
    if (change === "workspace") state.selectedWorkspace = { ...graphWorkspace, id: "other" };
    if (change === "path") state.selectedWorkspace = { ...graphWorkspace, path: "/other" };
    if (change === "session") state.selectedSession = { ...graphSession, id: "other" };
    if (change === "archive") state.selectedSession = { ...graphSession, archived: true };
    if (change === "unload") vi.spyOn(pluginRegistry(app), "getActivityRailItems").mockReturnValue([]);
    setAppState(app, state);
    app.requestUpdate();
    await settleHost(app);
    expect(graph.isConnected).toBe(false);
    expect(app.renderRoot.querySelector("plugin-activity-dialog")).toBeNull();
    const settings = rail.shadowRoot?.querySelector<HTMLButtonElement>(".settings-button");
    expect(rail.shadowRoot?.activeElement).toBe(settings);
  });

  it("restores focus only for the most recently closed dialog generation", async () => {
    const { app } = await mountGraphHost();
    const open: unknown = Reflect.get(app, "openActivityRailItem");
    if (typeof open !== "function") throw new Error("Missing activity opener");
    const firstRestore = vi.fn();
    const secondRestore = vi.fn();
    Reflect.apply(open, app, ["session-graph:session.graph", firstRestore]);
    await settleHost(app);
    pluginActivityDialog(app).context.host.close();
    Reflect.apply(open, app, ["session-graph:session.graph", secondRestore]);
    activityContext(app).host.close();
    await settleHost(app);
    expect(firstRestore).not.toHaveBeenCalled();
    expect(secondRestore).toHaveBeenCalledOnce();
  });

  it("returns focus to the original desktop activity button when it remains connected", async () => {
    const { app } = await mountGraphHost();
    const rail = activityRail(app);
    const source = drawerPluginButton(rail);
    source.click();
    await settleHost(app);
    pluginActivityDialog(app).shadowRoot?.querySelector<HTMLButtonElement>(".plugin-activity-close")?.click();
    await settleHost(app);
    expect(source.isConnected).toBe(true);
    expect(rail.shadowRoot?.activeElement).toBe(source);
  });
});

const graphProject = { id: "project", name: "Project", path: "/work/project", createdAt: "now" };
const graphWorkspace = { id: "workspace", projectId: "project", path: "/work/project", label: "main", isMain: true, isGitRepo: true, isGitWorktree: false };
const graphSession: SessionInfo = { id: "session", cwd: "/work/project", path: "/sessions/session.jsonl", created: "now", modified: "now", firstMessage: "Graph", messageCount: 1 };

function graphHostState(): AppState {
  return { ...initialAppState(), selectedProject: graphProject, selectedWorkspace: graphWorkspace, selectedSession: graphSession };
}

function installedProjectManager(): SkillsResponse {
  return { skills: [{ name: "project-manager", description: "Project manager", filePath: "/skills/pm/SKILL.md", baseDir: "/skills/pm", disableModelInvocation: false, sourceInfo: { scope: "user" } }] };
}

async function mountGraphHost(reason?: "scan-budget" | "journal-overflow") {
  vi.stubGlobal("matchMedia", () => compactMediaQuery(true));
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const catalog = vi.spyOn(skillsConfigApi, "list").mockResolvedValue(installedProjectManager());
  const app = new PiWebUiApp();
  mountedApp = app;
  for (const method of ["connectSpeechInputSettings", "synchronizeProjectCatalogPolling", "connectBrowserNotifications", "applyPreferredTheme", "connectRealtime", "renegotiateUnreadMachines", "refreshWorkspaceActivity", "loadClientConfig", "ensureGatewayPluginsLoaded", "synchronizeWorkspaceTasksObservationForSelectedWorkspace", "loadProjectsAndRestoreRoute", "syncWindowTitle"]) {
    stubMethod(app, method, Promise.resolve());
  }
  stubMethod(Reflect.get(app, "hostSpeech"), "refreshStatus", Promise.resolve());
  stubMethod(Reflect.get(app, "recentProjects"), "load", Promise.resolve());
  setAppState(app, graphHostState());
  const shell: unknown = Reflect.get(app, "appShell");
  if (typeof shell !== "object" || shell === null) throw new Error("Missing app shell");
  Reflect.set(shell, "isDesktopActivityRailLayout", true);
  Reflect.set(shell, "isMobileNavigationLayout", false);
  const plugin: unknown = graphPlugin;
  if (!isPlugin(plugin)) throw new Error("Invalid Session Graph plugin");
  pluginRegistry(app).register({ id: "session-graph", plugin });
  const service: unknown = Reflect.get(app, "sessionLinks");
  if (!(service instanceof SessionLinksController)) throw new Error("Missing session-links service");
  const link = { id: "graph-link", target: "/tmp/progress", kind: "file" as const, sessionId: graphSession.id, occurrences: 1, branchEpoch: 1, source: { kind: "assistant" as const }, firstOrdinal: { message: 0, part: 0, match: 0 }, lastOrdinal: { message: 0, part: 0, match: 0 } };
  const snapshot: PluginSessionLinkSnapshot = { revision: 1, status: reason === undefined ? "ready" : "incomplete", machineId: "local", sessionId: graphSession.id, sessionCwd: graphSession.cwd, branchEpoch: 1, messageCount: 1, links: [link], truncated: reason !== undefined, ...(reason === undefined ? {} : { incompleteReason: reason }) };
  vi.spyOn(service, "snapshot").mockReturnValue(snapshot);
  const text = BUILD_U;
  const read = vi.spyOn(service, "read").mockResolvedValue({ ok: true, link, text, size: text.length, sha256: "a".repeat(64), fetchedAt: "2026-11-24T00:00:00Z", mediaType: "text/plain" });
  vi.spyOn(service, "probe").mockResolvedValue({ ok: true, link, text, bytes: text.length, truncated: false, mediaType: "text/plain" });
  const refresh = vi.spyOn(service, "refresh").mockResolvedValue();
  documentVisibility("visible");
  document.body.append(app);
  await settleHost(app);
  return { app, catalog, links: { read, refresh } };
}

function stubMethod(target: unknown, name: string, result?: unknown): void {
  if (typeof target !== "object" || target === null || typeof Reflect.get(target, name) !== "function") throw new Error(`Missing ${name}`);
  Reflect.set(target, name, vi.fn(() => result));
}

async function settleHost(app: PiWebUiAppElement): Promise<void> {
  // Drain controller promises and their Lit publications without advancing polling timers.
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  await app.updateComplete;
  await activityRail(app).updateComplete;
  const dialog = app.renderRoot.querySelector<PluginActivityDialogElement>("plugin-activity-dialog");
  await dialog?.updateComplete;
}

function graphElement(dialog: PluginActivityDialogElement): HTMLElement {
  const graph = dialog.shadowRoot?.querySelector<HTMLElement>("session-linked-graph");
  if (graph === null || graph === undefined) throw new Error("Expected mounted graph element");
  return graph;
}

function isPlugin(value: unknown): value is PiWebUiPlugin {
  return typeof value === "object" && value !== null && Reflect.get(value, "apiVersion") === 1
    && typeof Reflect.get(value, "activate") === "function";
}

function updateAppState(app: PiWebUiAppElement, patch: Partial<AppState>): void {
  const update: unknown = Reflect.get(app, "setState");
  if (typeof update !== "function") throw new Error("Missing app state updater");
  Reflect.apply(update, app, [patch]);
}

function activityContext(app: PiWebUiAppElement): ActivityRailContext {
  const createContext: unknown = Reflect.get(app, "createActivityRailContext");
  if (!isActivityContextFactory(createContext)) throw new Error("Missing activity context factory");
  return createContext.call(app, "session-graph:session.graph");
}

function isActivityContextFactory(value: unknown): value is (this: PiWebUiAppElement, id: string) => ActivityRailContext {
  return typeof value === "function";
}

function documentVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function mountWithoutAppSideEffects(app: PiWebUiAppElement): void {
  mountedApp = app;
  vi.spyOn(PiWebUiApp.prototype, "connectedCallback").mockImplementation(function (this: PiWebUiAppElement): void {
    LitElement.prototype.connectedCallback.call(this);
  });
  vi.spyOn(PiWebUiApp.prototype, "disconnectedCallback").mockImplementation(function (this: PiWebUiAppElement): void {
    LitElement.prototype.disconnectedCallback.call(this);
  });
  document.body.append(app);
}

function registerActivityPlugin(app: PiWebUiAppElement): void {
  pluginRegistry(app).register({
    id: "focus-example",
    plugin: {
      apiVersion: 1,
      name: "Focus example",
      activate: () => ({
        contributions: {
          activityRailItems: [{
            id: "drawer",
            title: "Drawer activity",
            icon: html`<svg aria-hidden="true"></svg>`,
            render: () => html`<p>Drawer activity body</p>`,
          }],
        },
      }),
    },
  });
}

function pluginRegistry(app: PiWebUiAppElement): PluginRegistry {
  const value: unknown = Reflect.get(app, "plugins");
  if (!(value instanceof PluginRegistry)) throw new Error("PiWebUiApp plugin registry is unavailable");
  return value;
}

function setAppState(app: PiWebUiAppElement, state: AppState): void {
  if (!Reflect.set(app, "state", state)) throw new Error("Could not set PiWebUiApp state");
}

function setCompactActivityRailLayout(app: PiWebUiAppElement): void {
  const appShell: unknown = Reflect.get(app, "appShell");
  if (typeof appShell !== "object" || appShell === null
    || !Reflect.set(appShell, "isDesktopActivityRailLayout", false)
    || !Reflect.set(appShell, "isMobileNavigationLayout", false)) {
    throw new Error("Could not configure PiWebUiApp compact activity-rail layout");
  }
}

function setMobileActivityRailLayout(app: PiWebUiAppElement): void {
  const appShell: unknown = Reflect.get(app, "appShell");
  if (typeof appShell !== "object" || appShell === null
    || !Reflect.set(appShell, "isDesktopActivityRailLayout", false)
    || !Reflect.set(appShell, "isMobileNavigationLayout", true)) {
    throw new Error("Could not configure PiWebUiApp mobile activity-rail layout");
  }
}

function appContextBar(app: PiWebUiAppElement): AppContextBarElement {
  const contextBar = app.renderRoot.querySelector("app-context-bar");
  if (!(contextBar instanceof AppContextBar)) throw new Error("Expected the compact app context bar");
  return contextBar;
}

function activityRailLauncher(contextBar: AppContextBarElement): HTMLButtonElement {
  const launcher = contextBar.shadowRoot?.querySelector<HTMLButtonElement>(".activity-rail-action-button");
  if (launcher === null || launcher === undefined) throw new Error("Expected the compact activity-rail launcher");
  return launcher;
}

function activityRail(app: PiWebUiAppElement): ActivityRailElement {
  const rail = app.renderRoot.querySelector("activity-rail");
  if (!(rail instanceof ActivityRail)) throw new Error("Expected the activity rail");
  return rail;
}

function drawerPluginButton(rail: ActivityRailElement): HTMLButtonElement {
  const source = rail.shadowRoot?.querySelector<HTMLButtonElement>(".plugin-rail-button");
  if (source === null || source === undefined) throw new Error("Expected the compact drawer plugin source");
  return source;
}

function pluginActivityDialog(app: PiWebUiAppElement): PluginActivityDialogElement {
  const dialog = app.renderRoot.querySelector("plugin-activity-dialog");
  if (!(dialog instanceof PluginActivityDialog)) throw new Error("Expected the active plugin activity dialog");
  return dialog;
}
