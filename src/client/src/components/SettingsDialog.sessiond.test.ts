import { afterEach, describe, expect, it, vi } from "vitest";
import type { TemplateResult } from "lit";
import { PI_WEBUI_CAPABILITIES } from "../../../shared/capabilities";
import { configApi, pluginsApi, type MachineRuntime, type PiWebUiConfigResponse, type PiWebUiPluginsResponse } from "../api";
import { SettingsDialog } from "./SettingsDialog";
import { callDialogPromise, callDialogUpdated, configResponse, deferred, getDialogProperty, pluginInfo, pluginsResponse, remoteMachine, runtimeWithPackageManagement as runtimeWithoutSelectedMachineSettings, secondRemoteMachine, setDialogProperty, stubWindowTimers } from "./SettingsDialog.testSupport";

const routeCapability = PI_WEBUI_CAPABILITIES.selectedMachineSettings;
const namingCapability = PI_WEBUI_CAPABILITIES.sessionNamingSettings;
const namingSavedMessage = "Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.";
const namingUnavailable = "Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.";

function namingRuntime(capabilities: NonNullable<MachineRuntime["capabilities"]> = [routeCapability, namingCapability]): MachineRuntime {
  return { machineId: remoteMachine.id, ok: true, checkedAt: "now", capabilities };
}

const unavailableNamingRuntimes: (MachineRuntime | undefined)[] = [
  undefined,
  namingRuntime([routeCapability]),
  namingRuntime([namingCapability]),
  namingRuntime([]),
  { ...namingRuntime(), ok: false },
  { machineId: remoteMachine.id, ok: true, checkedAt: "now" },
  { ...namingRuntime(), machineId: secondRemoteMachine.id },
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("settings-dialog session daemon machine targeting", () => {
  it("keeps gateway settings loads on the gateway config/plugin endpoints", async () => {
    const config = configResponse({ host: "127.0.0.1" });
    const plugins: PiWebUiPluginsResponse = { plugins: [] };
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(config);
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(plugins);
    const dialog = new SettingsDialog();

    await callDialogPromise(dialog, "loadConfig");

    expect(configSpy.mock.calls).toEqual([[]]);
    expect(pluginsSpy.mock.calls).toEqual([[]]);
    expect(getDialogProperty(dialog, "configResponse")).toBe(config);
    expect(getDialogProperty(dialog, "pluginsResponse")).toBe(plugins);
    expect(getDialogProperty(dialog, "error")).toBe("");
    expect(getDialogProperty(dialog, "loading")).toBe(false);
  });

  it("loads session-daemon config from the selected machine", async () => {
    const config = configResponse({ spawnSessions: false, subsessions: true });
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(config);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    await callDialogPromise(dialog, "loadSessiondConfigForTarget");

    expect(configSpy.mock.calls).toEqual([["remote-a"]]);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(config);
    expect(getDialogProperty(dialog, "sessiondError")).toBe("");
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  });

  it("reloads desired config and the active runtime descriptor together", async () => {
    const config = configResponse({ agent: { command: "agent-lab", dir: "/srv/agent-lab" } });
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(config);
    const runtimeRefresh = vi.fn(() => Promise.resolve());
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.onRefreshMachineRuntime = runtimeRefresh;

    await callDialogPromise(dialog, "reloadSessiondState");

    expect(configSpy).toHaveBeenCalledWith(remoteMachine.id);
    expect(runtimeRefresh).toHaveBeenCalledWith(remoteMachine.id);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(config);
  });

  it("saves local session-daemon config through the local machine alias and updates local daemon state", async () => {
    stubWindowTimers();
    const gatewayConfig = configResponse({ host: "127.0.0.1", spawnSessions: false, subsessions: false });
    const savedConfig = configResponse({ spawnSessions: true });
    const saveSpy = vi.spyOn(configApi, "saveConfig").mockResolvedValue(savedConfig);
    const dialog = new SettingsDialog();
    setDialogProperty(dialog, "configResponse", gatewayConfig);

    await callDialogPromise(dialog, "saveSessiondConfig", { spawnSessions: true });

    expect(saveSpy.mock.calls).toEqual([[{ spawnSessions: true }, "local"]]);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(savedConfig);
    expect(getDialogProperty(dialog, "configResponse")).toMatchObject({ config: { host: "127.0.0.1", spawnSessions: true, subsessions: false } });
    expect(getDialogProperty(dialog, "savedMessage")).toBe("Config saved.");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("fails closed for a remote agent-profile save without granular support", async () => {
    const saveSpy = vi.spyOn(configApi, "saveConfig").mockResolvedValue(configResponse({ agent: { command: "agent-lab", dir: "/srv/agent-lab" } }));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = {
      machineId: remoteMachine.id,
      ok: true,
      checkedAt: "now",
      capabilities: [PI_WEBUI_CAPABILITIES.selectedMachineSettings],
    };

    await callDialogPromise(dialog, "saveSessiondConfig", { agent: { command: "agent-lab", dir: "/srv/agent-lab" } });

    expect(saveSpy).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "sessiondError")).toBe("Pi-compatible agent profile settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
  });

  it("saves a remote agent profile when granular support is advertised", async () => {
    stubWindowTimers();
    const patch = { agent: { command: "agent-lab", dir: "/srv/agent-lab" } };
    const saved = configResponse(patch);
    const saveSpy = vi.spyOn(configApi, "saveConfig").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = {
      machineId: remoteMachine.id,
      ok: true,
      checkedAt: "now",
      capabilities: [PI_WEBUI_CAPABILITIES.selectedMachineSettings, PI_WEBUI_CAPABILITIES.agentProfileConfig],
    };

    await callDialogPromise(dialog, "saveSessiondConfig", patch);

    expect(saveSpy).toHaveBeenCalledWith(patch, remoteMachine.id);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
  });

  it("ignores stale session-daemon load responses after the selected machine changes", async () => {
    const load = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(load.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const loadPromise = callDialogPromise(dialog, "loadSessiondConfigForTarget");
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    load.resolve(configResponse({ spawnSessions: false }));
    await loadPromise;

    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "sessiondError")).toBe("");
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  });

  it("ignores stale session-daemon save responses after the selected machine changes", async () => {
    stubWindowTimers();
    const save = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "saveConfig").mockReturnValue(save.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    const savePromise = callDialogPromise(dialog, "saveSessiondConfig", { subsessions: true });
    expect(getDialogProperty(dialog, "saving")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    expect(getDialogProperty(dialog, "saving")).toBe(true);
    save.resolve(configResponse({ subsessions: true }));
    await savePromise;

    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("skips selected-machine settings loads when the remote runtime does not advertise support", async () => {
    const configSpy = vi.spyOn(configApi, "config").mockResolvedValue(configResponse({ spawnSessions: true }));
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(pluginsResponse([pluginInfo("info", true)]));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithoutSelectedMachineSettings;

    await callDialogPromise(dialog, "loadSessiondConfigForTarget");
    await callDialogPromise(dialog, "loadAccessConfigForTarget");
    await callDialogPromise(dialog, "loadPluginsForTarget");

    expect(configSpy).not.toHaveBeenCalled();
    expect(pluginsSpy).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "accessConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "selectedPluginConfigResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "sessiondError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
    expect(getDialogProperty(dialog, "accessError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
    expect(getDialogProperty(dialog, "pluginError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
  });

  it("does not save remote selected-machine settings when runtime support is missing", async () => {
    const saveSpy = vi.spyOn(configApi, "saveConfig").mockResolvedValue(configResponse({ spawnSessions: true }));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithoutSelectedMachineSettings;
    setDialogProperty(dialog, "selectedPluginConfigResponse", configResponse({ plugins: { info: { enabled: true } } }));

    await callDialogPromise(dialog, "saveSessiondConfig", { spawnSessions: true });
    await callDialogPromise(dialog, "saveMachineAccessConfig", { pathAccess: { allowedPaths: ["/mnt/share"] } });
    await callDialogPromise(dialog, "togglePlugin", "info", false);

    expect(saveSpy).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "sessiondError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
    expect(getDialogProperty(dialog, "accessError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
    expect(getDialogProperty(dialog, "pluginError")).toBe("Selected-machine settings are not available on Lab Mac. Update and restart PI WEBUI on that machine, then try again.");
  });

  it("shows selected-machine settings errors with the selected target name", async () => {
    vi.spyOn(configApi, "config").mockRejectedValue(new Error("Remote machine unavailable"));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;

    await callDialogPromise(dialog, "loadSessiondConfigForTarget");

    expect(getDialogProperty(dialog, "sessiondError")).toBe("Failed to load session-daemon config from Lab Mac (remote machine): Could not reach Lab Mac for selected-machine settings. Check the machine connection and try again.");
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
  });

  it.each(unavailableNamingRuntimes.map((runtime, index) => ({ runtime, index })))("blocks direct naming saves for runtime case $index", async ({ runtime }) => {
    const save = vi.spyOn(configApi, "saveConfig");
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtime;
    for (const patch of [
      { sessionNaming: { prompt: "Use Chinese", maxLength: 12 } },
      { sessionNaming: {} },
      { sessionNaming: {}, spawnSessions: false },
    ]) {
      setDialogProperty(dialog, "savedMessage", namingSavedMessage);
      await callDialogPromise(dialog, "saveSessiondConfig", patch);
      expect(save).not.toHaveBeenCalled();
      expect(getDialogProperty(dialog, "sessiondError")).toBe(namingUnavailable);
      expect(getDialogProperty(dialog, "savedMessage")).toBe("");
      expect(getDialogProperty(dialog, "saving")).toBe(false);
    }
  });

  it.each([{}, { prompt: "Use Chinese", maxLength: 12 }])("saves supported remote naming and clears through the remote id %j", async (sessionNaming) => {
    stubWindowTimers();
    const saved = configResponse({ sessionNaming });
    const save = vi.spyOn(configApi, "saveConfig").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    const gateway = configResponse({ host: "127.0.0.1" });
    setDialogProperty(dialog, "configResponse", gateway);
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming });
    expect(save).toHaveBeenCalledExactlyOnceWith({ sessionNaming }, remoteMachine.id);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
    expect(getDialogProperty(dialog, "sessiondConfigTargetId")).toBe(remoteMachine.id);
    expect(getDialogProperty(dialog, "configResponse")).toBe(gateway);
    expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
  });

  it("uses local naming without runtime and keeps unrelated remote saves usable", async () => {
    stubWindowTimers();
    const saved = configResponse({ sessionNaming: {} });
    const save = vi.spyOn(configApi, "saveConfig").mockResolvedValue(saved);
    const local = new SettingsDialog();
    setDialogProperty(local, "configResponse", configResponse({ host: "127.0.0.1" }));
    await callDialogPromise(local, "saveSessiondConfig", { sessionNaming: {} });
    expect(save).toHaveBeenLastCalledWith({ sessionNaming: {} }, "local");
    expect(getDialogProperty(local, "configResponse")).toMatchObject({ config: { host: "127.0.0.1", sessionNaming: {} } });
    const remote = new SettingsDialog();
    remote.machine = remoteMachine;
    remote.machineRuntime = namingRuntime([routeCapability, PI_WEBUI_CAPABILITIES.agentProfileConfig]);
    for (const patch of [{ spawnSessions: false }, { subsessions: true }, { agent: { command: "pi", dir: "/srv/pi" } }]) {
      await callDialogPromise(remote, "saveSessiondConfig", patch);
      expect(save).toHaveBeenLastCalledWith(patch, remoteMachine.id);
      expect(getDialogProperty(remote, "savedMessage")).toBe("Config saved.");
    }
  });

  it("rechecks the latest naming capability after preparing the panel", async () => {
    const save = vi.spyOn(configApi, "saveConfig");
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
    dialog.machineRuntime = namingRuntime([routeCapability]);
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
    expect(save).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "sessiondError")).toBe(namingUnavailable);
  });

  it("binds local target, support, and the response owned by the loaded target", async () => {
    const saved = configResponse({ sessionNaming: { prompt: "Local" } });
    const load = vi.spyOn(configApi, "config").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    await callDialogPromise(dialog, "loadSessiondConfigForTarget");
    expect(load).toHaveBeenCalledExactlyOnceWith("local");
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
    expect(getDialogProperty(dialog, "sessiondConfigTargetId")).toBe("local");
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".targetId=")).toBe("local");
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBe(saved);
  });

  it("binds supported remote naming to the selected id and hides it before target reset", async () => {
    const saved = configResponse({ sessionNaming: { prompt: "Remote" } });
    const load = vi.spyOn(configApi, "config").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    await callDialogPromise(dialog, "loadSessiondConfigForTarget");
    expect(load).toHaveBeenCalledExactlyOnceWith(remoteMachine.id);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
    expect(getDialogProperty(dialog, "sessiondConfigTargetId")).toBe(remoteMachine.id);
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".targetId=")).toBe(remoteMachine.id);
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBe(saved);
    dialog.machine = secondRemoteMachine;
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".targetId=")).toBe(secondRemoteMachine.id);
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBeUndefined();
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
  });

  it("keeps one shared GET for route-only remotes while naming remains unavailable", async () => {
    const saved = configResponse({ sessionNaming: { prompt: "Incidental response" } });
    const load = vi.spyOn(configApi, "config").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime([routeCapability]);
    await callDialogPromise(dialog, "loadSessiondConfigForTarget");
    expect(load).toHaveBeenCalledExactlyOnceWith(remoteMachine.id);
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(saved);
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toMatchObject({ state: "unsupported", message: namingUnavailable });
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBe(saved);
  });

  it("recomputes naming support without reloading the shared config", async () => {
    const saved = configResponse({ sessionNaming: { prompt: "Use Chinese" } });
    const load = vi.spyOn(configApi, "config").mockResolvedValue(saved);
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime([routeCapability]);
    await callDialogPromise(dialog, "loadSessiondConfigForTarget");
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toMatchObject({ state: "unsupported", message: namingUnavailable });
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBe(saved);
    const oldRuntime = dialog.machineRuntime;
    dialog.machineRuntime = namingRuntime();
    callDialogUpdated(dialog, new Map([["machineRuntime", oldRuntime]]));
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".namingSupport=")).toEqual({ state: "supported" });
    expect(load).toHaveBeenCalledOnce();
    dialog.machine = secondRemoteMachine;
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".targetId=")).toBe(secondRemoteMachine.id);
    expect(templateValueAfterMarker(renderActiveSection(dialog), ".configResponse=")).toBeUndefined();
  });

  it.each(["success", "failure"] as const)("suppresses an earlier A visit save %s and retains busy ownership", async (outcome) => {
    stubWindowTimers();
    const pending = deferred<PiWebUiConfigResponse>();
    const save = vi.spyOn(configApi, "saveConfig").mockReturnValue(pending.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    expect(getDialogProperty(dialog, "saving")).toBe(true);
    dialog.machine = remoteMachine;
    callDialogUpdated(dialog, new Map([["machine", secondRemoteMachine]]));
    const current = configResponse({ sessionNaming: { prompt: "New visit" } });
    setDialogProperty(dialog, "sessiondConfigResponse", current);
    setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { prompt: "Second save" } });
    expect(save).toHaveBeenCalledOnce();
    expect(getDialogProperty(dialog, "saving")).toBe(true);
    if (outcome === "success") pending.resolve(configResponse({ sessionNaming: {} }));
    else pending.reject(new Error("Remote machine timeout"));
    await saving;
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
    expect(getDialogProperty(dialog, "sessiondError")).toBe("");
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it.each(["before", "during"] as const)("retires a GET started %s a successful naming save", async (when) => {
    stubWindowTimers();
    const read = deferred<PiWebUiConfigResponse>();
    const write = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(read.promise);
    vi.spyOn(configApi, "saveConfig").mockReturnValue(write.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    let loading: Promise<void> | undefined;
    if (when === "before") loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
    const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 20 } });
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
    if (when === "during") loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
    const committed = configResponse({ sessionNaming: { maxLength: 20 } });
    write.resolve(committed);
    await saving;
    read.resolve(configResponse({ sessionNaming: { maxLength: 12 } }));
    await loading;
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(committed);
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
    expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
  });

  it.each(["success", "failure"] as const)("retires a pre-save GET that settles with %s while a naming save is pending", async (outcome) => {
    stubWindowTimers();
    const read = deferred<PiWebUiConfigResponse>();
    const write = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(read.promise);
    vi.spyOn(configApi, "saveConfig").mockReturnValue(write.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    const current = configResponse({ sessionNaming: { maxLength: 12 } });
    const committed = configResponse({ sessionNaming: { maxLength: 20 } });
    setDialogProperty(dialog, "sessiondConfigResponse", current);
    setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);

    const loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
    const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 20 } });

    try {
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
      expect(getDialogProperty(dialog, "saving")).toBe(true);
      if (outcome === "success") read.resolve(configResponse({ sessionNaming: { maxLength: 8 } }));
      else read.reject(new Error("Remote machine unavailable"));
      await loading;

      expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
      expect(getDialogProperty(dialog, "sessiondError")).toBe("");
      expect(getDialogProperty(dialog, "savedMessage")).toBe("");
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
      expect(getDialogProperty(dialog, "saving")).toBe(true);

      write.resolve(committed);
      await saving;

      expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(committed);
      expect(getDialogProperty(dialog, "sessiondError")).toBe("");
      expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
      expect(getDialogProperty(dialog, "saving")).toBe(false);
    } finally {
      read.resolve(configResponse({ sessionNaming: { maxLength: 8 } }));
      write.resolve(committed);
      await Promise.all([loading, saving]);
    }
  });

  it("clears a reload error when a pending naming save succeeds", async () => {
    stubWindowTimers();
    const read = deferred<PiWebUiConfigResponse>();
    const write = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(read.promise);
    vi.spyOn(configApi, "saveConfig").mockReturnValue(write.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    const current = configResponse({ sessionNaming: { maxLength: 12 } });
    const committed = configResponse({ sessionNaming: { maxLength: 20 } });
    setDialogProperty(dialog, "sessiondConfigResponse", current);
    setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);

    const saving = callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 20 } });
    const reloading = callDialogPromise(dialog, "reloadSessiondState");

    try {
      expect(getDialogProperty(dialog, "saving")).toBe(true);
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(true);
      read.reject(new Error("Remote machine unavailable"));
      await reloading;

      expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
      expect(getDialogProperty(dialog, "sessiondError")).toBe("Failed to load session-daemon config from Lab Mac (remote machine): Could not reach Lab Mac for selected-machine settings. Check the machine connection and try again.");
      expect(getDialogProperty(dialog, "savedMessage")).toBe("");
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
      expect(getDialogProperty(dialog, "saving")).toBe(true);

      write.resolve(committed);
      await saving;

      expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(committed);
      expect(getDialogProperty(dialog, "sessiondConfigTargetId")).toBe(remoteMachine.id);
      expect(getDialogProperty(dialog, "sessiondError")).toBe("");
      expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
      expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
      expect(getDialogProperty(dialog, "saving")).toBe(false);
    } finally {
      read.resolve(current);
      write.resolve(committed);
      await Promise.all([reloading, saving]);
    }
  });

  it.each(["success", "failure"] as const)("suppresses an earlier A visit load %s", async (outcome) => {
    const pending = deferred<PiWebUiConfigResponse>();
    vi.spyOn(configApi, "config").mockReturnValue(pending.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    const loading = callDialogPromise(dialog, "loadSessiondConfigForTarget");
    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    dialog.machine = remoteMachine;
    callDialogUpdated(dialog, new Map([["machine", secondRemoteMachine]]));
    const current = configResponse({ sessionNaming: { prompt: "Current visit" } });
    setDialogProperty(dialog, "sessiondConfigResponse", current);
    setDialogProperty(dialog, "sessiondConfigTargetId", remoteMachine.id);
    setDialogProperty(dialog, "savedMessage", namingSavedMessage);
    if (outcome === "success") pending.resolve(configResponse({ sessionNaming: {} }));
    else pending.reject(new Error("Remote machine unavailable"));
    await loading;
    expect(getDialogProperty(dialog, "sessiondConfigResponse")).toBe(current);
    expect(getDialogProperty(dialog, "sessiondLoading")).toBe(false);
    expect(getDialogProperty(dialog, "sessiondError")).toBe("");
    expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
  });

  it.each([
    {
      source: "Remote machine timeout",
      friendly: "Timed out while contacting Lab Mac for selected-machine settings. The operation may still be running remotely; reload before retrying.",
    },
    {
      source: "Remote machine unavailable",
      friendly: "Could not reach Lab Mac for selected-machine settings. Check the machine connection and try again.",
    },
    {
      source: "PI WEBUI selected-machine config sessionNaming.maxLength must be an integer between 1 and 120: request",
      friendly: "PI WEBUI selected-machine config sessionNaming.maxLength must be an integer between 1 and 120: request",
    },
  ])("keeps target-qualified save failure $source without success or retry", async ({ source, friendly }) => {
    stubWindowTimers();
    const save = vi.spyOn(configApi, "saveConfig").mockRejectedValue(new Error(source));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime();
    setDialogProperty(dialog, "savedMessage", namingSavedMessage);
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: { maxLength: 12 } });
    expect(save).toHaveBeenCalledOnce();
    expect(getDialogProperty(dialog, "sessiondError")).toBe(`Failed to save session-daemon config on Lab Mac (remote machine): ${friendly}`);
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("expires the custom naming notice and preserves a newer different notice", async () => {
    const callbacks: (() => void)[] = [];
    const clearTimeout = vi.fn();
    const setTimeout = vi.fn((callback: () => void) => { callbacks.push(callback); return callbacks.length; });
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.spyOn(configApi, "saveConfig").mockResolvedValue(configResponse({ sessionNaming: {} }));
    const dialog = new SettingsDialog();
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
    expect(getDialogProperty(dialog, "savedMessage")).toBe(namingSavedMessage);
    expect(setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 3000);
    callbacks[0]?.();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
    setDialogProperty(dialog, "savedMessage", "Newer notice");
    callbacks[0]?.();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("Newer notice");
    dialog.disconnectedCallback();
    expect(getDialogProperty(dialog, "savedMessageTimer")).toBeUndefined();
  });

  it("clears an earlier notice without scheduling success when naming is blocked", async () => {
    const setTimeout = vi.fn(() => 1);
    vi.stubGlobal("window", { setTimeout, clearTimeout: vi.fn() });
    const save = vi.spyOn(configApi, "saveConfig");
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = namingRuntime([routeCapability]);
    setDialogProperty(dialog, "savedMessage", namingSavedMessage);
    await callDialogPromise(dialog, "saveSessiondConfig", { sessionNaming: {} });
    expect(save).not.toHaveBeenCalled();
    expect(setTimeout).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "savedMessage")).toBe("");
  });

  it("binds the daemon listener descriptor into the session daemon panel", () => {
    const listener = { kind: "tcp" as const, host: "0.0.0.0", port: 8810, hostSource: "config" as const, portSource: "config" as const };
    const dialog = new SettingsDialog();
    dialog.section = "sessiond";
    dialog.machineRuntime = {
      machineId: "local",
      ok: true,
      checkedAt: "now",
      components: {
        web: { component: "web", label: "Web/UI", available: true, capabilities: [] },
        sessiond: { component: "sessiond", label: "Session daemon", available: true, capabilities: [], sessiondListener: listener },
      },
      capabilities: [],
    };

    expect(templateValueAfterMarker(renderActiveSection(dialog), ".sessiondListener=")).toEqual(listener);
  });
});

function renderActiveSection(dialog: SettingsDialog): TemplateResult {
  const render: unknown = Reflect.get(dialog, "renderActiveSection");
  if (typeof render !== "function") throw new Error("SettingsDialog.renderActiveSection is not callable");
  const result: unknown = Reflect.apply(render, dialog, []);
  if (!isTemplateResult(result)) throw new Error("SettingsDialog.renderActiveSection did not return a template");
  return result;
}

function isTemplateResult(value: unknown): value is TemplateResult {
  return typeof value === "object" && value !== null && "strings" in value && "values" in value;
}

function templateValueAfterMarker(template: TemplateResult, marker: string): unknown {
  const index = template.strings.findIndex((text) => text.includes(marker));
  if (index === -1) throw new Error(`Template marker not found: ${marker}`);
  return template.values[index];
}
