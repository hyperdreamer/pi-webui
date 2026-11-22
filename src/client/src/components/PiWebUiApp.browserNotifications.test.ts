// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../appState";
import { initialAppState } from "../appState";
import type { Machine, MachineRuntime, Project, SessionInfo, SessionUnreadEvent, SessionUnreadSummary, Workspace } from "../api";
import { sessionsApi } from "../api";
import { PI_WEBUI_CAPABILITIES } from "../../../shared/capabilities";
import type {
  BrowserNotificationAvailability,
  BrowserNotificationControllerPort,
  BrowserNotificationControllerSnapshot,
} from "../browserNotifications/controller";
import type { BrowserAlertSessionIdentity } from "../browserNotifications/completionCandidates";
import type { BrowserRealtimeEvent } from "../sessionSocket";
import { readRoute } from "../route";
import { isTemplateResult, templateValueAfterMarker } from "../templateInspection.testSupport";
import { PiWebUiApp, type PiWebUiAppDependencies } from "./PiWebUiApp";
import type { ActionPalette } from "./ActionPalette";
import type { SettingsDialog } from "./SettingsDialog";

afterEach(() => {
  vi.unstubAllGlobals();
  if ("matchMedia" in window && typeof window.matchMedia !== "function") {
    window.matchMedia = matchMedia;
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

function matchMedia(query: string): MediaQueryList {
  return {
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
}

describe("PiWebUiApp browser notifications", () => {
  it("settings_receives_origin_scoped_controller_state", async () => {
    const recording = createRecordingControllerFactory({
      ...unavailableAvailability(),
      notificationApi: "supported",
      secureContext: true,
      permission: "granted",
      coordination: { state: "available" },
    });
    vi.stubGlobal("matchMedia", matchMedia);
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("settings loader unavailable")));
    const app = new PiWebUiApp({ createBrowserNotificationController: recording.factory });
    const local = machine("local", "Local");
    const remote = machine("remote", "Remote");
    setAppState(app, { ...initialAppState(), machines: [local, remote], selectedMachine: local });
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    invokePrivateVoid(app, "connectBrowserNotifications");
    const record = recording.controllers[0];
    if (record === undefined) throw new Error("Browser notification controller was not recorded");
    document.body.append(app);
    await app.updateComplete;

    const openNotifications = async () => {
      updateAppState(app, { actionPaletteOpen: true });
      await app.updateComplete;
      const palette = app.renderRoot.querySelector<ActionPalette>("action-palette");
      if (palette === null) throw new Error("Action palette was not mounted");
      await palette.updateComplete;
      const paletteRoot = palette.shadowRoot;
      if (paletteRoot === null) throw new Error("Action palette shadow root was not mounted");
      const open = [...paletteRoot.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent.includes("Open Settings"));
      if (open === undefined) throw new Error("Open Settings action was not rendered");
      open.click();
      await Promise.resolve();
      await app.updateComplete;
      const dialog = app.renderRoot.querySelector<SettingsDialog>("settings-dialog");
      if (dialog === null) throw new Error("Settings dialog was not mounted");
      await dialog.updateComplete;
      const dialogRoot = dialog.shadowRoot;
      if (dialogRoot === null) throw new Error("Settings shadow root was not mounted");
      const notifications = [...dialogRoot.querySelectorAll<HTMLButtonElement>("nav button")]
        .find((button) => button.textContent.includes("Notifications"));
      if (notifications === undefined) throw new Error("Notifications navigation was not rendered");
      notifications.click();
      await app.updateComplete;
      await dialog.updateComplete;
      const panel = dialog.shadowRoot?.querySelector("settings-notifications-panel");
      if (panel === null || panel === undefined) throw new Error("Notifications panel was not mounted");
      await panel.updateComplete;
      return { dialog, panel };
    };

    const first = await openNotifications();
    expect(first.dialog.machine).toEqual(local);
    expect(first.panel.state).toEqual(record.controller.snapshot);
    const firstToggle = first.panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    if (firstToggle === null || firstToggle === undefined) throw new Error("Notification switch was not rendered");
    firstToggle.click();
    await app.updateComplete;
    await first.dialog.updateComplete;
    await first.panel.updateComplete;
    expect(record.controller.snapshot.preference.enabled).toBe(true);
    expect(first.panel.state?.preference.enabled).toBe(true);
    first.panel.shadowRoot?.querySelector<HTMLButtonElement>("button")?.click();
    const close = first.dialog.shadowRoot?.querySelector<HTMLButtonElement>("button[aria-label='Close settings']");
    if (close === null || close === undefined) throw new Error("Settings close action was not rendered");
    close.click();
    await app.updateComplete;
    expect(app.renderRoot.querySelector("settings-dialog")).toBeNull();
    expect(first.dialog.isConnected).toBe(false);
    expect(record.controller.snapshot.preference.enabled).toBe(true);
    expect(record.events).not.toContainEqual(["dispose"]);

    const machines: unknown = Reflect.get(app, "machines");
    const projects: unknown = Reflect.get(app, "projects");
    if (typeof machines !== "object" || machines === null || typeof projects !== "object" || projects === null) {
      throw new Error("Machine or project controller is unavailable");
    }
    if (!Reflect.set(projects, "loadProjects", () => Promise.resolve(false))) throw new Error("Could not stub project loading");
    if (!Reflect.set(machines, "refreshMachineHealth", () => Promise.resolve())) throw new Error("Could not stub machine health");
    if (!Reflect.set(machines, "refreshMachineRuntime", () => Promise.resolve())) throw new Error("Could not stub machine runtime");
    const selectMachine: unknown = Reflect.get(machines, "selectMachine");
    if (typeof selectMachine !== "function") throw new Error("Machine selection is unavailable");
    await Reflect.apply(selectMachine, machines, [remote]);
    await app.updateComplete;
    const second = await openNotifications();
    expect(second.dialog).not.toBe(first.dialog);
    expect(second.dialog.machine).toEqual(remote);
    expect(second.panel.state).toEqual(record.controller.snapshot);
    expect(second.panel.state?.preference.enabled).toBe(true);
    expect(second.panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']")?.checked).toBe(true);
    expect(Reflect.get(app, "browserNotifications")).toBe(record.controller);
    expect(recording.controllers).toHaveLength(1);
    second.panel.shadowRoot?.querySelector<HTMLButtonElement>("button")?.click();
    expect(record.events).toContainEqual(["enabled", true]);
    expect(record.events.filter((event) => event[0] === "test")).toHaveLength(2);
    invokePrivateVoid(app, "disconnectBrowserNotifications");
    // Removing the app schedules another Lit update that needs the test globals.
    app.remove();
    await app.updateComplete;
    expect(app.isUpdatePending).toBe(false);
  });

  it("notification_names_are_scoped_to_the_candidates_machine_and_workspace", () => {
    const recording = createRecordingControllerFactory();
    const app = createApp({ createBrowserNotificationController: recording.factory }).app;
    const localSession = session("same-id", "/repo", { name: "Local session" });
    const localProject = { ...projectRecord("project", "/repo"), name: "Local project" };
    installSelectedState(app, localSession, localProject, workspaceRecord("workspace", localProject.id, "/repo"), "chat");
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    invokePrivateVoid(app, "connectBrowserNotifications");
    const resolveNames = recording.options[0]?.resolveNames;
    if (resolveNames === undefined) throw new Error("Browser notification name resolver was not captured");

    expect(resolveNames(alertIdentity("local", localSession))).toEqual({ sessionName: "Local session", projectName: "Local project" });
    expect(resolveNames(alertIdentity("remote", localSession))).toEqual({ sessionName: undefined, projectName: undefined });
    expect(resolveNames({ machineId: "local", sessionId: localSession.id, workspacePath: "/other" })).toEqual({ sessionName: undefined, projectName: undefined });
    invokePrivateVoid(app, "disconnectBrowserNotifications");
  });

  it("app_forwards_selected_and_other_machine_socket_receipts", () => {
    const app = createApp().app;
    const order: string[] = [];
    const alert = {
      receiveSocketEvent: vi.fn((machineId: string) => { order.push(`alert:${machineId}`); }),
    };
    if (!Reflect.set(app, "browserNotifications", alert)) throw new Error("Could not install browser controller");
    const unread: unknown = Reflect.get(app, "sessionUnread");
    if (typeof unread !== "object" || unread === null) throw new Error("Session unread controller is unavailable");
    const applyEvent = vi.fn((machineId: string) => { order.push(`projection:${machineId}`); });
    if (!Reflect.set(unread, "applyEvent", applyEvent)) throw new Error("Could not install unread projection handler");

    const event = unreadEvent(1, unreadSummary(session("s"), 1));
    invokeRealtimeHandler(app, "local", event);
    invokeMachineActivityHandler(app, "remote", event);

    expect(order).toEqual(["alert:local", "projection:local", "alert:remote", "projection:remote"]);
    expect(alert.receiveSocketEvent).toHaveBeenCalledTimes(2);
  });

  it("app_forwards_snapshots_capabilities_and_retained_machines", async () => {
    const fetchMock = stubJsonFetch({ catalogId: "catalog-a", catalogRevision: 2, sessions: [] });
    const recording = createRecordingControllerFactory();
    const app = createApp({ createBrowserNotificationController: recording.factory }).app;
    const local = machine("local", "local");
    if (!Reflect.set(app, "state", { ...initialAppState(), machines: [local], selectedMachine: local })) {
      throw new Error("Could not install app machine state");
    }
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    invokePrivateVoid(app, "connectBrowserNotifications");

    const controllerRecord = recording.controllers[0];
    if (controllerRecord === undefined) throw new Error("Browser notification controller was not recorded");
    expect(controllerRecord.events).toContainEqual(["retain", ["local"]]);
    const machines: unknown = Reflect.get(app, "machines");
    if (typeof machines !== "object" || machines === null) throw new Error("Machine controller is unavailable");
    if (!Reflect.set(machines, "refreshMachineRuntime", () => Promise.resolve(supportedRuntime("local")))) {
      throw new Error("Could not stub machine runtime refresh");
    }
    updateAppState(app, { machineRuntimes: { local: supportedRuntime("local") } });
    await invokePrivatePromise(app, "renegotiateUnreadMachine", "local");
    await vi.waitFor(() => {
      expect(controllerRecord.events).toContainEqual(["snapshot", "local", "catalog-a", 2]);
    });

    expect(controllerRecord.events).toContainEqual(["capability", "local", "unknown"]);
    expect(controllerRecord.events).toContainEqual(["capability", "local", "supported"]);
    expect(controllerRecord.events).toContainEqual(["snapshot", "local", "catalog-a", 2]);

    updateAppState(app, { machineRuntimes: { local: runtimeWithoutUnread("local") } });
    invokePrivateVoid(app, "syncSessionUnreadMachines");
    expect(controllerRecord.events).toContainEqual(["capability", "local", "unsupported"]);

    updateAppState(app, { machines: [], machineRuntimes: {} });
    invokePrivateVoid(app, "syncSessionUnreadMachines");
    expect(controllerRecord.events).toContainEqual(["retain", []]);

    invokePrivateVoid(app, "disconnectBrowserNotifications");
    expect(controllerRecord.events.at(-2)).toEqual(["retain", []]);
    expect(controllerRecord.events.at(-1)).toEqual(["dispose"]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("viewer_uses_committed_ready_and_unobscured_chat", () => {
    const recording = createRecordingControllerFactory();
    const app = createApp({ createBrowserNotificationController: recording.factory }).app;
    const target = session("selected", "/repo");
    const project = projectRecord("project", "/repo");
    const workspace = workspaceRecord("workspace", project.id, "/repo");
    installSelectedState(app, target, project, workspace, "chat");
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    invokePrivateVoid(app, "connectBrowserNotifications");
    const options = recording.options[0];
    if (options === undefined) throw new Error("Browser notification options were not captured");
    const identity = alertIdentity("local", target);

    expect(options.isActiveChat(identity)).toBe(false);
    if (!Reflect.set(app, "committedChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set committed identity");
    expect(options.isActiveChat(identity)).toBe(false);
    if (!Reflect.set(app, "readyChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set ready identity");
    expect(options.isActiveChat(identity)).toBe(true);

    if (!Reflect.set(app, "settingsSection", "general")) throw new Error("Could not open settings");
    expect(options.isActiveChat(identity)).toBe(false);
    if (!Reflect.set(app, "settingsSection", undefined)) throw new Error("Could not close settings");
    if (!Reflect.set(app, "terminalModalOpen", true)) throw new Error("Could not open terminal modal");
    expect(options.isActiveChat(identity)).toBe(false);
  });

  it("same_id_on_another_machine_or_workspace_is_not_viewing", () => {
    const recording = createRecordingControllerFactory();
    const app = createApp({ createBrowserNotificationController: recording.factory }).app;
    const target = session("same-id", "/repo");
    installSelectedState(app, target, projectRecord("project", "/repo"), workspaceRecord("workspace", "project", "/repo"), "chat");
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    if (!Reflect.set(app, "committedChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set committed identity");
    if (!Reflect.set(app, "readyChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set ready identity");
    invokePrivateVoid(app, "connectBrowserNotifications");
    const options = recording.options[0];
    if (options === undefined) throw new Error("Browser notification options were not captured");

    expect(options.isActiveChat(alertIdentity("local", target))).toBe(true);
    expect(options.isActiveChat({ machineId: "remote", sessionId: target.id, workspacePath: target.cwd })).toBe(false);
    expect(options.isActiveChat({ machineId: "local", sessionId: target.id, workspacePath: "/other" })).toBe(false);
  });

  it("responsive_viewer_predicate_preserves_app_contract", () => {
    const recording = createRecordingControllerFactory();
    const fixture = createApp({ createBrowserNotificationController: recording.factory }, "https://pi.example.test/", { mobileNavigation: true, desktopSideBySide: false });
    const app = fixture.app;
    const target = session("responsive", "/repo");
    installSelectedState(app, target, projectRecord("project", "/repo"), workspaceRecord("workspace", "project", "/repo"), "chat");
    if (!Reflect.set(app, "unreadConnected", true)) throw new Error("Could not connect unread state");
    if (!Reflect.set(app, "committedChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set committed identity");
    if (!Reflect.set(app, "readyChatIdentity", JSON.stringify(["local", target.id, target.cwd]))) throw new Error("Could not set ready identity");
    invokePrivateVoid(app, "connectBrowserNotifications");
    const options = recording.options[0];
    if (options === undefined) throw new Error("Browser notification options were not captured");
    const identity = alertIdentity("local", target);

    expect(options.isActiveChat(identity)).toBe(true);
    updateAppState(app, { mainView: "navigation" });
    expect(options.isActiveChat(identity)).toBe(false);
    const appShell: unknown = Reflect.get(app, "appShell");
    if (typeof appShell !== "object" || appShell === null || !Reflect.set(appShell, "isMobileNavigationLayout", false)) {
      throw new Error("Could not select desktop navigation layout");
    }
    expect(options.isActiveChat(identity)).toBe(true);
    updateAppState(app, { mainView: "core:workspace.files" });
    expect(options.isActiveChat(identity)).toBe(false);
    fixture.setDesktopSideBySide(true);
    expect(options.isActiveChat(identity)).toBe(true);
  });

  it("click_activation_dismisses_settings_and_tool_and_writes_chat_route", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/?settings=general");
    const { app, recording, calls, location } = fixture;
    const navigate = recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");
    await navigate(alertIdentity("remote", calls.targetSession));

    expect(calls.order).toEqual(["machine", "runtime", "projects", "sessions", "project"]);
    expect(Reflect.get(app, "settingsSection")).toBeUndefined();
    expect(Reflect.get(app, "terminalModalOpen")).toBe(false);
    expect(appState(app).mainView).toBe("chat");
    expect(location.pathname).toBe("/nested/pi-webui/");
    expect(readRoute()).toMatchObject({ machineId: "remote", projectId: calls.project.id, workspaceId: calls.workspace.id, sessionId: calls.targetSession.id, view: "chat" });
    expect(location.search).not.toContain("settings=");
    expect(calls.routeWrites.filter((route) => route.includes("project=")).length).toBe(1);
  });

  it.each([false, true])("click_activation_waits_for_inflight_runtime_negotiation (superseded: %s)", async (superseded) => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/");
    const pendingRuntime = deferred<MachineRuntime | undefined>();
    const refreshes: unknown = Reflect.get(fixture.app, "unreadRuntimeRefreshes");
    if (!(refreshes instanceof Map)) throw new Error("Runtime negotiation map is unavailable");
    refreshes.set("remote", pendingRuntime.promise);
    void pendingRuntime.promise.then(() => { refreshes.delete("remote"); });
    const machines: unknown = Reflect.get(fixture.app, "machines");
    if (typeof machines !== "object" || machines === null) throw new Error("Machine controller is unavailable");
    const refreshRuntime = vi.fn().mockResolvedValue(supportedRuntime("remote"));
    if (!Reflect.set(machines, "refreshMachineRuntime", refreshRuntime)) throw new Error("Could not observe runtime refresh");
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");

    const activation = navigate(alertIdentity("remote", fixture.calls.targetSession));
    await vi.waitFor(() => { expect(appState(fixture.app).selectedMachine?.id).toBe("remote"); });
    expect(refreshRuntime).not.toHaveBeenCalled();
    expect(fixture.calls.routeWrites).toEqual([]);
    pendingRuntime.resolve(superseded ? undefined : supportedRuntime("remote"));
    await activation;

    expect(appState(fixture.app).error).toBe("");
    expect(readRoute()).toMatchObject({ machineId: "remote", workspaceId: fixture.calls.workspace.id, sessionId: fixture.calls.targetSession.id, view: "chat" });
    expect(refreshRuntime).toHaveBeenCalledTimes(superseded ? 1 : 0);
  });

  it("click_activation_reports_each_unavailable_target", async () => {
    const cases: { reason: "machine-unavailable" | "workspace-missing" | "session-missing"; expected: string }[] = [
      { reason: "machine-unavailable", expected: "The machine for this browser notification is unavailable." },
      { reason: "workspace-missing", expected: "The workspace for this browser notification is no longer available." },
      { reason: "session-missing", expected: "The session for this browser notification is no longer available." },
    ];
    for (const current of cases) {
      const fixture = activationFixture("https://pi.example.test/nested/pi-webui/", current.reason);
      const navigate = fixture.recording.options[0]?.navigate;
      if (navigate === undefined) throw new Error("Browser notification navigation was not captured");
      await navigate(alertIdentity("remote", fixture.calls.targetSession));
      expect(appState(fixture.app).error).toBe(current.expected);
      expect(fixture.calls.routeWrites.filter((route) => route.includes("project=")).length).toBe(0);
    }
  });

  it("click_activation_verifies_selection_before_route_write", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/", "session-fallback");
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");
    await navigate(alertIdentity("remote", fixture.calls.targetSession));

    expect(appState(fixture.app).error).toBe("The session for this browser notification is no longer available.");
    expect(fixture.calls.routeWrites.filter((route) => route.includes("project=")).length).toBe(0);
  });

  it("empty_machine_default_project_cannot_write_partial_alert_route", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/", "empty-default");
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");
    await navigate(alertIdentity("remote", fixture.calls.targetSession));

    expect(appState(fixture.app).error).toBe("The workspace for this browser notification is no longer available.");
    expect(fixture.calls.routeWrites.filter((route) => route.includes("project=")).length).toBe(0);
  });

  it("click_activation_supersession_cannot_write_stale_route", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/");
    const firstSessions = deferred<SessionInfo[]>();
    const secondSessions = deferred<SessionInfo[]>();
    const firstTarget = fixture.calls.targetSession;
    const secondTarget = session("second", "/repo-second");
    const firstWorkspace = fixture.calls.workspace;
    const secondWorkspace = workspaceRecord("workspace-second", fixture.calls.project.id, secondTarget.cwd);
    const sessionsSpy = vi.spyOn(sessionsApi, "sessions").mockImplementation((cwd: string) => (
      cwd === firstTarget.cwd ? firstSessions.promise : secondSessions.promise
    ));
    const workspaces: unknown = Reflect.get(fixture.app, "workspaces");
    if (typeof workspaces !== "object" || workspaces === null) throw new Error("Workspace controller is unavailable");
    updateAppState(fixture.app, { workspaces: [firstWorkspace, secondWorkspace] });
    const selectProject = vi.fn((project: Project, options: { workspaceId: string }) => {
      const workspace = options.workspaceId === firstWorkspace.id ? firstWorkspace : secondWorkspace;
      const target = workspace.id === firstWorkspace.id ? firstTarget : secondTarget;
      updateAppState(fixture.app, { selectedProject: project, selectedWorkspace: workspace, sessions: [target], selectedSession: target });
    });
    const selectWorkspace = vi.fn();
    if (!Reflect.set(workspaces, "selectProject", selectProject)) throw new Error("Could not stub project selection");
    if (!Reflect.set(workspaces, "selectWorkspace", selectWorkspace)) throw new Error("Could not stub workspace selection");

    const observeAppMethod = (name: string) => {
      const method: unknown = Reflect.get(fixture.app, name);
      if (typeof method !== "function") throw new Error(`PiWebUiApp.${name} is unavailable`);
      const spy = vi.fn((...args: unknown[]): unknown => Reflect.apply(method, fixture.app, args));
      if (!Reflect.set(fixture.app, name, spy)) throw new Error(`Could not observe ${name}`);
      return spy;
    };
    const dismissOverlays = observeAppMethod("dismissBrowserNotificationOverlays");
    const reportFailure = observeAppMethod("reportBrowserNotificationTargetFailure");
    const writeRoute = observeAppMethod("replaceRouteAndClearWorkspaceQuery");
    const setState = observeAppMethod("setState");
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");

    const first = navigate(alertIdentity("remote", firstTarget));
    await vi.waitFor(() => { expect(sessionsSpy).toHaveBeenCalledWith(firstTarget.cwd, "remote"); });
    const second = navigate(alertIdentity("remote", secondTarget));
    await vi.waitFor(() => { expect(sessionsSpy).toHaveBeenCalledWith(secondTarget.cwd, "remote"); });
    secondSessions.resolve([secondTarget]);
    await second;
    expect(selectProject).toHaveBeenCalledExactlyOnceWith(fixture.calls.project, {
      workspaceId: secondWorkspace.id, sessionId: secondTarget.id, updateUrl: false,
    });
    expect(writeRoute).toHaveBeenCalledOnce();
    expect(readRoute()).toMatchObject({ workspaceId: secondWorkspace.id, sessionId: secondTarget.id });
    expect(appState(fixture.app).selectedSession).toEqual(secondTarget);

    selectProject.mockClear();
    selectWorkspace.mockClear();
    dismissOverlays.mockClear();
    reportFailure.mockClear();
    writeRoute.mockClear();
    setState.mockClear();
    fixture.calls.routeWrites.length = 0;
    fixture.calls.order.length = 0;

    firstSessions.resolve([firstTarget]);
    await first;
    expect(selectProject).not.toHaveBeenCalled();
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(dismissOverlays).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();
    expect(writeRoute).not.toHaveBeenCalled();
    expect(setState).not.toHaveBeenCalled();
    expect(fixture.calls.order).toEqual([]);
    expect(fixture.calls.routeWrites).toEqual([]);
    expect(appState(fixture.app).selectedWorkspace).toEqual(secondWorkspace);
    expect(appState(fixture.app).selectedSession).toEqual(secondTarget);
    expect(readRoute()).toMatchObject({ workspaceId: secondWorkspace.id, sessionId: secondTarget.id });
  });

  it.each([
    { label: "workspace tool", method: "openWorkspaceTool", view: "core:workspace.terminal" as const },
    { label: "main view", method: "selectMainView", view: "chat" as const },
  ])("user $label selection supersedes pending alert navigation", async ({ method, view }) => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/");
    const pendingSessions = deferred<SessionInfo[]>();
    const sessionsSpy = vi.spyOn(sessionsApi, "sessions").mockImplementation(() => pendingSessions.promise);
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");

    const activation = navigate(alertIdentity("remote", fixture.calls.targetSession));
    await vi.waitFor(() => { expect(sessionsSpy).toHaveBeenCalled(); });
    invokePrivateVoid(fixture.app, method, view);

    expect(readRoute().view).toBe(view);
    pendingSessions.resolve([fixture.calls.targetSession]);
    await activation;
    expect(appState(fixture.app).mainView).toBe(view);
    expect(readRoute().view).toBe(view);
  });

  it("recent project selection supersedes a pending alert navigation", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/");
    const pendingSessions = deferred<SessionInfo[]>();
    const sessionsSpy = vi.spyOn(sessionsApi, "sessions").mockImplementation(() => pendingSessions.promise);
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");

    const userProject = projectRecord("user-project", "/user-project");
    const userWorkspace = workspaceRecord("user-workspace", userProject.id, userProject.path);
    const userSession = session("user-session", userWorkspace.path);
    const workspaces: unknown = Reflect.get(fixture.app, "workspaces");
    if (typeof workspaces !== "object" || workspaces === null) throw new Error("Workspace controller is unavailable");
    if (!Reflect.set(workspaces, "selectProject", (project: Project) => {
      updateAppState(fixture.app, {
        selectedProject: project,
        selectedWorkspace: userWorkspace,
        selectedSession: userSession,
      });
      invokePrivateVoid(fixture.app, "updateUrl");
    })) throw new Error("Could not stub project selection");

    const activation = navigate(alertIdentity("remote", fixture.calls.targetSession));
    await vi.waitFor(() => { expect(sessionsSpy).toHaveBeenCalled(); });

    // This node-environment fixture cannot render a DOM. Inspect the specific
    // Recent Projects binding to exercise its selection and route effects.
    const rendered = invokePrivate(fixture.app, "renderRecentProjectsTab");
    if (!isTemplateResult(rendered)) throw new Error("Recent Projects did not render a template");
    const openRegistered: unknown = templateValueAfterMarker(rendered, ".onOpenRegistered=");
    if (typeof openRegistered !== "function") throw new Error("Recent Projects open action is unavailable");
    Reflect.apply(openRegistered, undefined, [userProject]);

    expect(readRoute().projectId).toBe(userProject.id);
    pendingSessions.resolve([fixture.calls.targetSession]);
    await activation;
    expect(appState(fixture.app).selectedProject).toEqual(userProject);
    expect(appState(fixture.app).selectedSession).toEqual(userSession);
    expect(readRoute()).toMatchObject({ projectId: userProject.id, workspaceId: userWorkspace.id, sessionId: userSession.id });
  });

  it.each([
    { supersede: false, expectedNotice: "start-failed" },
    { supersede: true, expectedNotice: undefined },
  ])("navigation start failure respects newer navigation (superseded: $supersede)", async ({ supersede, expectedNotice }) => {
    const { app } = createApp();
    const project = projectRecord("project", "/repo");
    const workspace = workspaceRecord("workspace", project.id, project.path);
    installSelectedState(app, session("selected", workspace.path), project, workspace, "navigation");
    const sessions: unknown = Reflect.get(app, "sessions");
    if (typeof sessions !== "object" || sessions === null) throw new Error("Session controller is unavailable");
    let rejectStart: ((reason: Error) => void) | undefined;
    const startRequest = new Promise<boolean>((_resolve, reject) => { rejectStart = reject; });
    if (!Reflect.set(sessions, "startSession", () => startRequest)) throw new Error("Could not stub session start");
    Object.defineProperty(app, "updateComplete", { configurable: true, value: Promise.resolve(true) });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });

    const start = invokePrivatePromise(app, "startSessionFromNavigation");
    expect(appState(app).mainView).toBe("chat");
    if (supersede) invokePrivateVoid(app, "selectMainView", "navigation");
    if (rejectStart === undefined) throw new Error("Session start did not begin");
    rejectStart(new Error("session daemon offline"));
    await start;
    await Promise.resolve();
    await Promise.resolve();
    const notice: unknown = Reflect.get(app, "starterNotice");
    if (expectedNotice === undefined) expect(notice).toBeUndefined();
    else expect(notice).toMatchObject({ kind: expectedNotice, message: "Could not start the session. session daemon offline" });
  });

  it("unexpected_alert_navigation_failure_rejects_to_the_browser_controller", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/");
    const originalReplaceState = fixture.window.history.replaceState;
    fixture.window.history.replaceState = (state: unknown, title: string, value: string | URL) => {
      const next = new URL(String(value), fixture.location.href);
      if (next.searchParams.has("project")) throw new Error("simulated target route write failure");
      originalReplaceState(state, title, value);
    };
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");

    await expect(navigate(alertIdentity("remote", fixture.calls.targetSession)))
      .rejects.toThrow("simulated target route write failure");
    expect(appState(fixture.app).error).toBe("Could not open the session for this browser notification.");
  });

  it("click_route_preserves_nested_mount_and_encoding", async () => {
    const fixture = activationFixture("https://pi.example.test/nested/pi-webui/?settings=general", "encoded");
    const navigate = fixture.recording.options[0]?.navigate;
    if (navigate === undefined) throw new Error("Browser notification navigation was not captured");
    await navigate(alertIdentity("local", fixture.calls.targetSession));

    expect(fixture.location.pathname).toBe("/nested/pi-webui/");
    expect(readRoute()).toMatchObject({
      projectId: fixture.calls.project.id,
      workspaceId: fixture.calls.workspace.id,
      sessionId: fixture.calls.targetSession.id,
      view: "chat",
    });
    expect(fixture.location.search).not.toContain("settings=");
    expect(fixture.location.href).not.toContain("/api/");
  });
});

interface RecordingController {
  readonly controller: BrowserNotificationControllerPort;
  readonly events: unknown[][];
}

interface ActivationCalls {
  order: string[];
  routeWrites: string[];
  project: Project;
  workspace: Workspace;
  targetSession: SessionInfo;
}

function createRecordingControllerFactory(availability = unavailableAvailability()): {
  factory: NonNullable<PiWebUiAppDependencies["createBrowserNotificationController"]>;
  controllers: RecordingController[];
  options: Parameters<NonNullable<PiWebUiAppDependencies["createBrowserNotificationController"]>>[0][];
} {
  const controllers: RecordingController[] = [];
  const options: Parameters<NonNullable<PiWebUiAppDependencies["createBrowserNotificationController"]>>[0][] = [];
  const factory: NonNullable<PiWebUiAppDependencies["createBrowserNotificationController"]> = (controllerOptions) => {
    const events: unknown[][] = [];
    let snapshot: BrowserNotificationControllerSnapshot = {
      preference: { version: 1, enabled: false },
      availability,
      enabling: false,
      testing: false,
      testResult: "idle",
    };
    const controller: BrowserNotificationControllerPort = {
      get snapshot() { return snapshot; },
      connect: () => { events.push(["connect"]); },
      receiveSocketEvent: (machineId) => { events.push(["socket", machineId]); },
      acceptSnapshot: (epoch) => { events.push(["snapshot", epoch.machineId, epoch.catalogId, epoch.catalogRevision]); },
      setCapability: (machineId, capability) => { events.push(["capability", machineId, capability]); },
      retainMachines: (machineIds) => { events.push(["retain", [...machineIds]]); },
      setEnabled: (enabled) => {
        events.push(["enabled", enabled]);
        snapshot = { ...snapshot, preference: { version: 1, enabled } };
        controllerOptions.onChange(snapshot);
        return Promise.resolve();
      },
      refreshAvailability: () => Promise.resolve(),
      sendTestNotification: () => { events.push(["test"]); return Promise.resolve("constructed" as const); },
      dispose: () => { events.push(["dispose"]); },
    };
    options.push(controllerOptions);
    controllers.push({ controller, events });
    return controller;
  };
  return { factory, controllers, options };
}

function unavailableAvailability(): BrowserNotificationAvailability {
  return {
    notificationApi: "unsupported",
    secureContext: false,
    permission: null,
    preferenceStorage: { state: "available" },
    coordination: { state: "checking" },
    viewerSuppression: "unavailable",
    operationError: null,
  };
}

function createApp(options: PiWebUiAppDependencies = {}, initialUrl = "https://pi.example.test/", layout: { mobileNavigation?: boolean; desktopSideBySide?: boolean } = {}): ReturnType<typeof browserWindow> & { app: PiWebUiApp } {
  const browser = browserWindow(initialUrl, layout.mobileNavigation === true, layout.desktopSideBySide ?? true);
  vi.stubGlobal("window", browser.window);
  vi.stubGlobal("document", browser.document);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const app = new PiWebUiApp(options);
  return { ...browser, app };
}

function updateAppState(app: PiWebUiApp, patch: Partial<AppState>): void {
  const current = appState(app);
  if (!Reflect.set(app, "state", { ...current, ...patch })) throw new Error("Could not update app state");
}

function appState(app: PiWebUiApp): AppState {
  const state: unknown = Reflect.get(app, "state");
  if (!isAppState(state)) throw new Error("PiWebUiApp state is unavailable");
  return state;
}

function isAppState(value: unknown): value is AppState {
  return typeof value === "object"
    && value !== null
    && "machineRuntimes" in value
    && "mainView" in value
    && "error" in value;
}

function browserWindow(initialUrl: string, mobileNavigation = false, desktopSideBySide = true) {
  const parsed = new URL(initialUrl);
  let isDesktopSideBySide = desktopSideBySide;
  const location = {
    href: parsed.toString(),
    origin: parsed.origin,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
  };
  const updateLocation = (value: string | URL): void => {
    const next = new URL(String(value), location.href);
    location.href = next.toString();
    location.origin = next.origin;
    location.pathname = next.pathname;
    location.search = next.search;
    location.hash = next.hash;
  };
  const storage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  let visible = true;
  let focused = true;
  const document = {
    baseURI: `${parsed.origin}${parsed.pathname}`,
    get visibilityState(): DocumentVisibilityState { return visible ? "visible" : "hidden"; },
    hasFocus: () => focused,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const window = {
    location,
    localStorage: storage,
    isSecureContext: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    focus: () => { focused = true; },
    matchMedia: (query: string) => ({
      matches: query.includes("max-width: 760px") ? mobileNavigation : query.includes("1181px") ? isDesktopSideBySide : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    history: {
      pushState: (_state: unknown, _title: string, value: string | URL) => { updateLocation(value); },
      replaceState: (_state: unknown, _title: string, value: string | URL) => { updateLocation(value); },
    },
    setInterval: () => 1,
    clearInterval: () => undefined,
    setTimeout: (callback: () => void, delayMs: number) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle: number) => { globalThis.clearTimeout(handle); },
  };
  return {
    window,
    document,
    location,
    setVisible: (next: boolean) => { visible = next; },
    setFocused: (next: boolean) => { focused = next; },
    setDesktopSideBySide: (next: boolean) => { isDesktopSideBySide = next; },
  };
}

function activationFixture(initialUrl: string, mode?: "machine-unavailable" | "workspace-missing" | "session-missing" | "session-fallback" | "empty-default" | "encoded") {
  const recording = createRecordingControllerFactory();
  const fixture = createApp({ createBrowserNotificationController: recording.factory }, initialUrl);
  const { app } = fixture;
  const targetMachine = machine("remote", "Remote");
  const localMachine = machine("local", "Local");
  const project = projectRecord(mode === "encoded" ? "project /? # 日本" : "project-remote", "/repo");
  const targetSession = session(mode === "encoded" ? "session /? # 日本" : "target", mode === "encoded" ? "/repo /? # 日本" : "/repo");
  const workspace = workspaceRecord(mode === "encoded" ? "workspace /? # 日本" : "workspace-target", project.id, targetSession.cwd);
  const calls: ActivationCalls = {
    order: [],
    routeWrites: [],
    project,
    workspace,
    targetSession,
  };
  const targetMachineAvailable = mode !== "machine-unavailable";
  const projects = mode === "empty-default" ? [] : [project];
  const workspaces = mode === "workspace-missing" || mode === "empty-default" ? [] : [workspace];
  setAppState(app, {
    ...initialAppState(),
    machines: targetMachineAvailable ? [localMachine, targetMachine] : [localMachine],
    selectedMachine: localMachine,
    projects,
    selectedProject: mode === "empty-default" ? undefined : project,
    workspaces,
    selectedWorkspace: mode === "empty-default" ? undefined : workspace,
    sessions: mode === "session-fallback" ? [session("fallback", targetSession.cwd)] : [targetSession],
    selectedSession: mode === "session-fallback" ? session("fallback", targetSession.cwd) : targetSession,
    mainView: "core:workspace.files",
  });
  const machineController: unknown = Reflect.get(app, "machines");
  if (typeof machineController !== "object" || machineController === null) throw new Error("Machine controller is unavailable");
  if (!Reflect.set(machineController, "selectMachine", (machineToSelect: Machine) => {
    calls.order.push("machine");
    updateAppState(app, { selectedMachine: machineToSelect });
  })) throw new Error("Could not stub machine selection");
  if (!Reflect.set(machineController, "refreshMachineRuntime", (machineId: string): MachineRuntime => {
    calls.order.push("runtime");
    return supportedRuntime(machineId);
  })) throw new Error("Could not stub machine runtime");
  const projectController: unknown = Reflect.get(app, "projects");
  if (typeof projectController !== "object" || projectController === null) throw new Error("Project controller is unavailable");
  if (!Reflect.set(projectController, "loadProjects", () => {
    calls.order.push("projects");
    if (mode === "empty-default") {
      updateAppState(app, { projects: [project], selectedProject: project });
      invokePrivateVoid(app, "updateUrl");
    }
    return true;
  })) throw new Error("Could not stub project loading");
  const workspaceController: unknown = Reflect.get(app, "workspaces");
  if (typeof workspaceController !== "object" || workspaceController === null) throw new Error("Workspace controller is unavailable");
  if (!Reflect.set(workspaceController, "selectProject", (selectedProject: Project) => {
    calls.order.push("project");
    if (mode === "session-fallback") {
      updateAppState(app, { selectedProject, selectedWorkspace: workspace, sessions: [session("fallback", targetSession.cwd)], selectedSession: session("fallback", targetSession.cwd) });
      return;
    }
    updateAppState(app, { selectedProject, selectedWorkspace: workspace, sessions: [targetSession], selectedSession: targetSession });
  })) throw new Error("Could not stub project selection");
  if (!Reflect.set(workspaceController, "selectWorkspace", () => undefined)) throw new Error("Could not stub workspace selection");
  vi.spyOn(sessionsApi, "sessions").mockImplementation((cwd: string) => {
    calls.order.push("sessions");
    return Promise.resolve(mode === "session-missing"
      ? []
      : mode === "session-fallback"
        ? [session("fallback", cwd)]
        : [targetSession]);
  });
  const routeWrites = calls.routeWrites;
  const originalReplaceState = fixture.window.history.replaceState;
  fixture.window.history.pushState = (_state: unknown, _title: string, value: string | URL) => {
    routeWrites.push(String(value));
    const next = new URL(String(value), fixture.location.href);
    fixture.location.href = next.toString();
    fixture.location.origin = next.origin;
    fixture.location.pathname = next.pathname;
    fixture.location.search = next.search;
    fixture.location.hash = next.hash;
  };
  fixture.window.history.replaceState = (_state: unknown, _title: string, value: string | URL) => {
    const next = new URL(String(value), fixture.location.href);
    if (next.searchParams.has("project") || next.searchParams.has("workspace") || next.searchParams.has("session")) routeWrites.push(String(value));
    originalReplaceState(_state, _title, value);
  };
  if (mode === "empty-default") {
    updateAppState(app, { workspaces: [], selectedWorkspace: undefined });
  }
  if (mode === "workspace-missing") {
    updateAppState(app, { selectedProject: project, workspaces: [] });
  }
  if (mode === "encoded") calls.project = project;
  if (Reflect.get(app, "unreadConnected") !== true) Reflect.set(app, "unreadConnected", true);
  invokePrivateVoid(app, "connectBrowserNotifications");
  return { ...fixture, recording, calls };
}

function installSelectedState(app: PiWebUiApp, selected: SessionInfo, project: Project, workspace: Workspace, mainView: AppState["mainView"]): void {
  setAppState(app, {
    ...initialAppState(),
    machines: [machine("local", "Local")],
    selectedMachine: machine("local", "Local"),
    projects: [project],
    selectedProject: project,
    workspaces: [workspace],
    selectedWorkspace: workspace,
    sessions: [selected],
    selectedSession: selected,
    mainView,
  });
}

function setAppState(app: PiWebUiApp, state: AppState): void {
  if (!Reflect.set(app, "state", state)) throw new Error("Could not set app state");
}

function invokeRealtimeHandler(app: PiWebUiApp, machineId: string, event: BrowserRealtimeEvent): void {
  invokePrivate(app, "handleRealtimeEvent", machineId, event);
}

function invokeMachineActivityHandler(app: PiWebUiApp, machineId: string, event: BrowserRealtimeEvent): void {
  invokePrivate(app, "handleMachineActivityEvent", machineId, event);
}

function invokePrivateVoid(app: PiWebUiApp, name: string, ...args: unknown[]): void {
  invokePrivate(app, name, ...args);
}

async function invokePrivatePromise(app: PiWebUiApp, name: string, ...args: unknown[]): Promise<void> {
  const method: unknown = Reflect.get(app, name);
  if (typeof method !== "function") throw new Error(`PiWebUiApp.${name} is unavailable`);
  await Reflect.apply(method, app, args);
}

function invokePrivate(app: PiWebUiApp, name: string, ...args: unknown[]): unknown {
  const method: unknown = Reflect.get(app, name);
  if (typeof method !== "function") throw new Error(`PiWebUiApp.${name} is unavailable`);
  return Reflect.apply(method, app, args);
}

function session(id: string, cwd = "/repo", overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    cwd,
    path: `${cwd}/${id}.jsonl`,
    created: "2026-07-20T00:00:00.000Z",
    modified: "2026-07-20T00:00:00.000Z",
    messageCount: 1,
    firstMessage: id,
    ...overrides,
  };
}

function projectRecord(id: string, path: string): Project {
  return { id, name: id, path, createdAt: "2026-07-20T00:00:00.000Z" };
}

function workspaceRecord(id: string, projectId: string, path: string): Workspace {
  return { id, projectId, path, label: id, isMain: true, isGitRepo: true, isGitWorktree: true };
}

function machine(id: string, name: string): Machine {
  return { id, name, kind: id === "local" ? "local" : "remote", createdAt: "2026-07-20T00:00:00.000Z", updatedAt: "2026-07-20T00:00:00.000Z" };
}

function supportedRuntime(machineId: string): MachineRuntime {
  return { machineId, ok: true, checkedAt: "now", capabilities: [PI_WEBUI_CAPABILITIES.sessionsUnread] };
}

function runtimeWithoutUnread(machineId: string): MachineRuntime {
  return { machineId, ok: true, checkedAt: "now", capabilities: [] };
}

function alertIdentity(machineId: string, target: SessionInfo): BrowserAlertSessionIdentity {
  return { machineId, sessionId: target.id, workspacePath: target.cwd };
}

function unreadSummary(target: SessionInfo, completionOrder: number): SessionUnreadSummary {
  return { sessionId: target.id, cwd: target.cwd, completionOrder, completedAt: "2026-07-20T00:00:01.000Z" };
}

function unreadEvent(catalogRevision: number, unread: SessionUnreadSummary): SessionUnreadEvent {
  return { type: "sessions.unread", catalogId: "catalog-a", catalogRevision, sessionId: unread.sessionId, cwd: unread.cwd, unread };
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => { resolvePromise = resolve; });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("Deferred promise is unavailable");
      resolvePromise(value);
    },
  };
}

function stubJsonFetch(body: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
