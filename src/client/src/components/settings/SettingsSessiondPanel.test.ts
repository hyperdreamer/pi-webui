// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveAgentProfileDescriptor, PiWebUiConfigResponse, PiWebUiConfigValues, PiWebUiSessiondListenerDescriptor } from "../../api";
import { SettingsSessiondPanel, sessiondDescription, sessiondPanelNotices, type SessiondPanelNoticeContext } from "./SettingsSessiondPanel";
import { SESSION_NAMING_PLACEHOLDERS } from "./settingsSessionNaming";

// Notice composition and description strings are asserted through the exported
// pure seams; the listener block is asserted with a real jsdom shadow-DOM
// harness because it is rendered, user-visible state. Static layout and styling
// remain unasserted.

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("session daemon panel notices", () => {
  it("names the selected machine in the scope description and restart notice", () => {
    const targetLabel = "Lab Mac (remote machine)";
    const config = configResponse({
      agent: { command: "agent-lab", dir: "/srv/agent-lab" },
      spawnSessions: true,
      subsessions: false,
    });

    expect(sessiondDescription(targetLabel)).toContain("Lab Mac (remote machine)");

    const notices = sessiondPanelNotices(config, noticeContext({
      activeProfile: activeProfile("pi", "/srv/pi"),
      targetLabel,
    }));

    expect(notices).toHaveLength(1);
    expect(notices[0]?.type).toBe("warning");
    expect(notices[0]?.title).toBe("Pi-compatible agent profile restart required on Lab Mac (remote machine)");
    expect(notices[0]?.content).not.toBe("");
  });

  it("orders save/load notices before the restart notice", () => {
    const config = configResponse({ agent: { command: "agent-lab", dir: "/srv/agent-lab" }, spawnSessions: false });

    const notices = sessiondPanelNotices(config, noticeContext({
      activeProfile: activeProfile("pi", "/srv/pi"),
      error: "Failed to save session-daemon config.",
      savedMessage: "Session daemon settings saved.",
    }));

    expect(notices.map((notice) => notice.type)).toEqual(["error", "success", "warning"]);
    expect(notices[0]?.content).toBe("Failed to save session-daemon config.");
    expect(notices[1]?.content).toBe("Session daemon settings saved.");
    expect(notices[2]?.title).toBe("Pi-compatible agent profile restart required on local (local gateway)");
  });

  it("adds no restart or activation guidance when the desired and active profiles match", () => {
    const config = configResponse({ agent: { command: "agent-lab", dir: "/srv/agent-lab" } });

    const notices = sessiondPanelNotices(config, noticeContext({
      activeProfile: activeProfile("agent-lab", "/srv/agent-lab"),
    }));

    expect(notices).toEqual([]);
  });

  it("reports only the blocking error and no activation guidance when config is unavailable", () => {
    const notices = sessiondPanelNotices(undefined, noticeContext({
      activeProfile: undefined,
      error: "Selected-machine settings are not available on Lab Mac.",
      targetLabel: "Lab Mac (remote machine)",
    }));

    expect(notices).toEqual([
      { type: "error", content: "Selected-machine settings are not available on Lab Mac." },
    ]);
  });
});

describe("session daemon panel save behavior", () => {
  it("submits command and directory together as one profile save", async () => {
    const panel = new SettingsSessiondPanel();
    const onSave = vi.fn();
    setPanelConfig(panel, configResponse({ agent: { command: "pi", dir: "/srv/pi" } }));
    setPanelProperty(panel, "agentDraft", { command: " alternate-agent ", dir: " /srv/alternate " });
    panel.onSave = onSave;
    const event = new Event("submit", { cancelable: true });

    await callPanelPromise(panel, "saveAgentProfile", event);

    expect(event.defaultPrevented).toBe(true);
    expect(onSave.mock.calls).toEqual([[{ agent: { command: "alternate-agent", dir: "/srv/alternate" } }]]);
  });

  it("preserves a dirty profile draft when an unrelated daemon setting is saved", () => {
    const panel = new SettingsSessiondPanel();
    const initial = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, spawnSessions: false });
    setPanelConfig(panel, initial);
    callPanelMethod(panel, "updateAgentDraft", { command: "alternate-agent", dir: "/srv/alternate" });

    const toggled = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, spawnSessions: true });
    panel.configResponse = toggled;
    callPanelMethod(panel, "willUpdate", new Map([["configResponse", initial]]));

    expect(Reflect.get(panel, "agentDraft")).toEqual({ command: "alternate-agent", dir: "/srv/alternate" });

    const saved = configResponse({ agent: { command: "alternate-agent", dir: "/srv/alternate" }, spawnSessions: true });
    panel.configResponse = saved;
    callPanelMethod(panel, "willUpdate", new Map([["configResponse", toggled]]));
    expect(Reflect.get(panel, "agentDraftDirty")).toBe(false);
  });
});

describe("automatic session naming form", () => {
  const namingSuccessMessage = "Automatic session naming saved. Automatic title attempts started after saving use these settings without restarting the session daemon. Existing names stay unchanged. An attempt already in flight retains the settings captured when it began.";

  it.each([{}, { sessionNaming: {} }])("keeps absent or empty naming fields genuinely empty", async (config) => {
    const panel = await mountNamingPanel(configResponse(config));
    const fields = namingFields(panel);
    expect(fields.prompt.value).toBe("");
    expect(fields.maxLength.value).toBe("");
    expect(fields.prompt.placeholder).toBe(SESSION_NAMING_PLACEHOLDERS.prompt);
    expect(fields.maxLength.placeholder).toBe("60");
    expect(fields.maxLength.type).toBe("text");
    expect(fields.maxLength.getAttribute("inputmode")).toBe("numeric");
    expect(fields.save.disabled).toBe(false);
    expect(namingForm(panel).querySelector('label[for="session-naming-prompt"]')).not.toBeNull();
    expect(namingForm(panel).querySelector('label[for="session-naming-max-length"]')).not.toBeNull();

    const onSave = vi.fn();
    panel.onSave = onSave;
    await submitNaming(panel);

    expect(onSave).toHaveBeenCalledExactlyOnceWith({ sessionNaming: {} });
    expect(panel.shadowRoot?.textContent).not.toContain("malformed");
    expect(namingForm(panel).querySelector(".override-badge")).toBeNull();
  });

  it.each([
    { patch: { prompt: "" }, expected: { maxLength: 12 } },
    { patch: { maxLength: "" }, expected: { prompt: "Use Chinese" } },
    { patch: { prompt: "", maxLength: "" }, expected: {} },
    { patch: { prompt: "  Use Chinese\nwith concise words  ", maxLength: " 20 " }, expected: { prompt: "Use Chinese\nwith concise words", maxLength: 20 } },
  ])("sends naming-only complete replacements $expected", async ({ patch, expected }) => {
    const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Use Chinese", maxLength: 12 } }));
    const onSave = vi.fn();
    panel.onSave = onSave;
    expect(namingFields(panel).prompt.value).toBe("Use Chinese");
    expect(namingFields(panel).maxLength.value).toBe("12");
    await editNaming(panel, patch);
    await submitNaming(panel);
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ sessionNaming: expected });
  });

  it.each(["bad", "1.5", "0", "121"])("keeps invalid numeric text %s and blocks submission", async (value) => {
    const panel = await mountNamingPanel();
    const onSave = vi.fn();
    panel.onSave = onSave;
    await editNaming(panel, { prompt: "Edited", maxLength: value });
    await submitNaming(panel);
    expect(onSave).not.toHaveBeenCalled();
    expect(namingFields(panel).maxLength.value).toBe(value);
    const frame = panel.shadowRoot?.querySelector("settings-panel-frame");
    expect(Reflect.get(frame ?? {}, "notices")).toContainEqual({ type: "error", content: "Maximum title length must be an integer from 1 to 120." });
    await editNaming(panel, { maxLength: "12" });
    expect(Reflect.get(panel, "namingLocalError")).toBe("");
  });

  it("retains drafts across callback rejection and parent-handled failure", async () => {
    const panel = await mountNamingPanel();
    await editNaming(panel, { prompt: "Edited", maxLength: "20" });
    panel.onSave = vi.fn(() => Promise.reject(new Error("request failed")));
    await callPanelPromise(panel, "saveSessionNaming", new Event("submit", { cancelable: true }));
    expect(namingFields(panel).prompt.value).toBe("Edited");
    panel.onSave = vi.fn(() => Promise.resolve());
    panel.error = "Failed to save session-daemon config on local (local gateway): disk failure";
    await submitNaming(panel);
    expect(namingFields(panel).prompt.value).toBe("Edited");
    expect(Reflect.get(panel, "namingDraftDirty")).toBe(true);
    panel.configResponse = configResponse({ sessionNaming: { prompt: "Edited", maxLength: 20 } });
    await panel.updateComplete;
    expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
  });

  it("keeps independent dirty drafts across unrelated responses", async () => {
    const panel = await mountNamingPanel(configResponse({ agent: { command: "pi", dir: "/srv/pi" } }));
    await editNaming(panel, { prompt: "Edited" });
    callPanelMethod(panel, "updateAgentDraft", { command: "other", dir: "/srv/other" });
    panel.configResponse = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, spawnSessions: true });
    await panel.updateComplete;
    expect(namingFields(panel).prompt.value).toBe("Edited");
    panel.configResponse = configResponse({ agent: { command: "pi", dir: "/srv/pi" }, sessionNaming: { prompt: "Edited" } });
    await panel.updateComplete;
    expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
    expect(Reflect.get(panel, "agentDraft")).toEqual({ command: "other", dir: "/srv/other" });
    expect(Reflect.get(panel, "agentDraftDirty")).toBe(true);
  });

  it("resets naming on target identity changes and unavailable config", async () => {
    const same = configResponse({ sessionNaming: { prompt: "Stored", maxLength: 12 } });
    const panel = await mountNamingPanel(same);
    panel.targetId = "a";
    panel.targetLabel = "same label";
    await panel.updateComplete;
    await editNaming(panel, { prompt: "Old target edit" });
    panel.targetId = "b";
    panel.configResponse = same;
    await panel.updateComplete;
    expect(namingFields(panel).prompt.value).toBe("Stored");
    expect(Reflect.get(panel, "namingDraftDirty")).toBe(false);
    panel.configResponse = undefined;
    await panel.updateComplete;
    expect(Reflect.get(panel, "namingDraft")).toEqual({ prompt: "", maxLength: "" });
    expect(Reflect.get(panel, "namingLocalError")).toBe("");
  });

  it.each(["unknown", "unsupported"] as const)("fails closed for %s naming and recovers same-target edits", async (state) => {
    const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Stored" }, spawnSessions: false }));
    const onSave = vi.fn();
    panel.onSave = onSave;
    await editNaming(panel, { prompt: "Keep this edit" });
    panel.namingSupport = { state, message: "Selected-machine settings are not available on Lab Mac." };
    await panel.updateComplete;
    expect(panel.shadowRoot?.textContent).toContain("Selected-machine settings are not available on Lab Mac.");
    expect(namingFields(panel).save.disabled).toBe(true);
    await callPanelPromise(panel, "saveSessionNaming", new Event("submit", { cancelable: true }));
    expect(onSave).not.toHaveBeenCalled();
    const toggle = panel.shadowRoot?.querySelector(".toggle input");
    expect(toggle instanceof HTMLInputElement && toggle.disabled).toBe(false);
    panel.namingSupport = { state: "supported" };
    await panel.updateComplete;
    expect(namingFields(panel).prompt.value).toBe("Keep this edit");
  });

  it("does not initialize configured values until support is verified", async () => {
    const panel = new SettingsSessiondPanel();
    panel.configResponse = configResponse({ sessionNaming: { prompt: "Stored", maxLength: 22 } });
    document.body.append(panel);
    await panel.updateComplete;
    expect(Reflect.get(panel, "namingDraft")).toEqual({ prompt: "", maxLength: "" });
    panel.namingSupport = { state: "supported" };
    await panel.updateComplete;
    expect(namingFields(panel).prompt.value).toBe("Stored");
    expect(namingFields(panel).maxLength.value).toBe("22");
  });

  it("blocks submission when support is unknown on a directly instantiated panel", async () => {
    const panel = new SettingsSessiondPanel();
    panel.configResponse = configResponse({ sessionNaming: { prompt: "Stored" } });
    const onSave = vi.fn();
    panel.onSave = onSave;
    document.body.append(panel);
    await panel.updateComplete;
    expect(namingFields(panel).save.disabled).toBe(true);
    await submitNaming(panel);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("disables every naming control while loading", async () => {
    const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Stored", maxLength: 12 } }));
    const onSave = vi.fn();
    panel.onSave = onSave;
    panel.loading = true;
    await panel.updateComplete;
    const fields = namingFields(panel);
    expect(fields.prompt.disabled).toBe(true);
    expect(fields.maxLength.disabled).toBe(true);
    expect(fields.save.disabled).toBe(true);
    await submitNaming(panel);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("disables every naming control while saving", async () => {
    const panel = await mountNamingPanel(configResponse({ sessionNaming: { prompt: "Stored", maxLength: 12 } }));
    const onSave = vi.fn();
    panel.onSave = onSave;
    panel.saving = true;
    await panel.updateComplete;
    const fields = namingFields(panel);
    expect(fields.prompt.disabled).toBe(true);
    expect(fields.maxLength.disabled).toBe(true);
    expect(fields.save.disabled).toBe(true);
    await submitNaming(panel);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps the existing unavailable configuration card when config is absent", async () => {
    const panel = new SettingsSessiondPanel();
    document.body.append(panel);
    await panel.updateComplete;
    expect(panel.shadowRoot?.querySelector('form[aria-label="Automatic session naming"]')).toBeNull();
    expect(panel.shadowRoot?.textContent).toContain("Configuration is unavailable. Reload to try again.");
    panel.loading = true;
    await panel.updateComplete;
    expect(panel.shadowRoot?.textContent).toContain("Loading configuration…");
  });

  it("shows the prompt-length validation error and retains the textarea draft", async () => {
    const panel = await mountNamingPanel();
    const onSave = vi.fn();
    panel.onSave = onSave;
    const prompt = "x".repeat(2_001);
    await editNaming(panel, { prompt });
    await submitNaming(panel);
    expect(onSave).not.toHaveBeenCalled();
    expect(namingFields(panel).prompt.value).toBe(prompt);
    expect(Reflect.get(panel.shadowRoot?.querySelector("settings-panel-frame") ?? {}, "notices")).toContainEqual({
      type: "error",
      content: "Title instruction must be at most 2000 characters.",
    });
  });

  it("renders required scope, default, model, and save timing guidance in order", async () => {
    const panel = await mountNamingPanel(configResponse({ sessionNaming: {} }));
    panel.targetLabel = "Lab Mac (remote machine)";
    panel.savedMessage = namingSuccessMessage;
    await panel.updateComplete;
    const root = panel.shadowRoot;
    if (root === null) throw new Error("Expected an open shadow root");
    const text = root.textContent;
    const configPath = root.querySelector(".config-path-card");
    const form = namingForm(panel);
    const listener = root.querySelector(".listener-card");
    if (configPath === null || listener === null) throw new Error("Missing config path or listener card");
    expect(configPath.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(form.compareDocumentPosition(listener) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(text).toContain("These settings are machine-global on Lab Mac (remote machine) and apply to new automatic titles.");
    expect(text).toContain("Optional. Leave empty to use the built-in instruction.");
    expect(text).toContain("measured in UTF-16 code units after trimming.");
    expect(text).toContain("Leave empty to use the default of 60.");
    expect(text).toContain("Optional integer from 1 through 120 Unicode code points.");
    expect(text).toContain("The instruction is a request to the title model.");
    expect(text).toContain("A requested language, separator, prefix, punctuation style, or output format is not guaranteed.");
    expect(text).toContain("Automatic title attempts started after saving use these settings without restarting the session daemon.");
    expect(text).toContain("Existing names stay unchanged.");
    expect(text).toContain("An attempt already in flight retains the settings captured when it began.");
    expect(sessiondDescription("Lab Mac (remote machine)")).toBe("Configure the Pi-compatible agent profile, session tools, and automatic session naming for Lab Mac (remote machine). Profile, session tool, and listener changes keep their existing restart requirements. Automatic naming changes apply to new title attempts without restarting the session daemon.");
    const notices = callPanelMethod(panel, "panelNotices", panel.configResponse);
    expect(notices).toContainEqual({ type: "success", content: namingSuccessMessage });
  });
});

async function mountNamingPanel(config: PiWebUiConfigResponse = configResponse({})): Promise<SettingsSessiondPanel> {
  const panel = new SettingsSessiondPanel();
  panel.configResponse = config;
  panel.namingSupport = { state: "supported" };
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}

function namingForm(panel: SettingsSessiondPanel): HTMLFormElement {
  const form = panel.shadowRoot?.querySelector('form[aria-label="Automatic session naming"]');
  if (!(form instanceof HTMLFormElement)) throw new Error("Missing naming form");
  return form;
}

function namingFields(panel: SettingsSessiondPanel): { prompt: HTMLTextAreaElement; maxLength: HTMLInputElement; save: HTMLButtonElement } {
  const form = namingForm(panel);
  const prompt = form.querySelector("#session-naming-prompt");
  const maxLength = form.querySelector("#session-naming-max-length");
  const save = form.querySelector('button[type="submit"]');
  if (!(prompt instanceof HTMLTextAreaElement) || !(maxLength instanceof HTMLInputElement) || !(save instanceof HTMLButtonElement)) {
    throw new Error("Missing naming controls");
  }
  return { prompt, maxLength, save };
}

async function editNaming(panel: SettingsSessiondPanel, patch: Partial<{ prompt: string; maxLength: string }>): Promise<void> {
  const fields = namingFields(panel);
  for (const key of ["prompt", "maxLength"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    fields[key].value = value;
    fields[key].dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }
  await panel.updateComplete;
}

async function submitNaming(panel: SettingsSessiondPanel): Promise<void> {
  namingForm(panel).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await panel.updateComplete;
  await Promise.resolve();
}

function noticeContext(overrides: Partial<SessiondPanelNoticeContext>): SessiondPanelNoticeContext {
  return {
    error: "",
    savedMessage: "",
    activeProfile: undefined,
    targetLabel: "local (local gateway)",
    profileEditingSupported: true,
    ...overrides,
  };
}

function activeProfile(command: string, dir: string): ActiveAgentProfileDescriptor {
  return {
    schemaVersion: 1,
    revision: `sha256:${"a".repeat(64)}`,
    command,
    dir,
    sessionDirEnvKeys: ["PI_WEBUI_AGENT_SESSION_DIR"],
  };
}

function setPanelConfig(panel: SettingsSessiondPanel, config: PiWebUiConfigResponse): void {
  panel.configResponse = config;
  callPanelMethod(panel, "willUpdate", new Map([["configResponse", undefined]]));
}

function setPanelProperty(panel: SettingsSessiondPanel, property: string, value: unknown): void {
  if (!Reflect.set(panel, property, value)) throw new Error(`Failed to set SettingsSessiondPanel property ${property}`);
}

async function callPanelPromise(panel: SettingsSessiondPanel, methodName: string, ...args: readonly unknown[]): Promise<void> {
  const result = callPanelMethod(panel, methodName, ...args);
  if (!(result instanceof Promise)) throw new Error(`SettingsSessiondPanel.${methodName} did not return a promise`);
  await result;
}

function callPanelMethod(panel: SettingsSessiondPanel, methodName: string, ...args: readonly unknown[]): unknown {
  const method: unknown = Reflect.get(panel, methodName);
  if (typeof method !== "function") throw new Error(`SettingsSessiondPanel.${methodName} is not callable`);
  return Reflect.apply(method, panel, args);
}

function configResponse(
  config: PiWebUiConfigValues,
  overrides: Partial<PiWebUiConfigResponse["envOverrides"]> = {},
  effectiveConfig: PiWebUiConfigValues = config,
): PiWebUiConfigResponse {
  return {
    path: "/tmp/pi-webui/config.json",
    exists: true,
    config,
    effectiveConfig,
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, agentCommand: false, agentDir: false, agentSessionDir: false, ...overrides },
  };
}

describe("session daemon panel listener block", () => {
  function tcp(host: string, port: number, hostSource: "env" | "config" | "default", portSource: "env" | "config"): PiWebUiSessiondListenerDescriptor {
    return { kind: "tcp", host, port, hostSource, portSource };
  }

  async function mountListenerPanel(config: PiWebUiConfigResponse, listener?: PiWebUiSessiondListenerDescriptor): Promise<SettingsSessiondPanel> {
    const panel = new SettingsSessiondPanel();
    panel.configResponse = config;
    if (listener !== undefined) panel.sessiondListener = listener;
    document.body.append(panel);
    await panel.updateComplete;
    return panel;
  }

  function listenerRoot(panel: SettingsSessiondPanel): ShadowRoot {
    const root = panel.shadowRoot;
    if (root === null) throw new Error("Expected an open shadow root");
    return root;
  }

  function listenerRows(panel: SettingsSessiondPanel): Element[] {
    return [...listenerRoot(panel).querySelectorAll(".listener-card dl > div")];
  }

  function rowValue(panel: SettingsSessiondPanel, label: string): string | undefined {
    for (const row of listenerRows(panel)) {
      if (row.querySelector("dt")?.textContent === label) return row.querySelector("dd")?.textContent.trim();
    }
    return undefined;
  }

  function rowBadges(panel: SettingsSessiondPanel, label: string): string[] {
    for (const row of listenerRows(panel)) {
      if (row.querySelector("dt")?.textContent === label) {
        return [...row.querySelectorAll(".override-badge")].map((badge) => badge.textContent);
      }
    }
    return [];
  }

  it("renders the read-only listener rows", async () => {
    const sessiond = { host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" };
    const panel = await mountListenerPanel(configResponse({ sessiond }, {}, { sessiond }), tcp("0.0.0.0", 8810, "config", "config"));
    const text = listenerRoot(panel).textContent;

    expect(text).toContain("Desired bind address");
    expect(text).toContain("Running bind address");
    expect(text).toContain("Web/API dial target");
    expect(text).toContain("0.0.0.0");
    expect(text).toContain("http://127.0.0.1:8810");
    expect(text).toContain("✓ daemon in sync");
    expect(rowValue(panel, "Running bind port")).toBe("8810");
    expect(listenerRoot(panel).querySelectorAll(".listener-card input, .listener-card button")).toHaveLength(0);
  });

  it("renders each verdict and the unavailable state", async () => {
    const sessiond = { host: "0.0.0.0", port: 8810 };
    const overridden = await mountListenerPanel(configResponse({ sessiond }), tcp("127.0.0.1", 8810, "env", "config"));
    expect(listenerRoot(overridden).textContent).toContain("one or more listener values come from the environment");

    document.body.replaceChildren();
    const restart = await mountListenerPanel(configResponse({ sessiond }), tcp("127.0.0.1", 9000, "config", "config"));
    expect(listenerRoot(restart).textContent).toContain("⚠ restart required");

    document.body.replaceChildren();
    const unavailable = await mountListenerPanel(configResponse({ sessiond }));
    expect(rowValue(unavailable, "Running bind address")).toBe("Unavailable");
    expect(rowValue(unavailable, "Running bind port")).toBe("Unavailable");
    expect(rowValue(unavailable, "Listener status")).toBe("");
    expect(listenerRoot(unavailable).textContent).not.toContain("✓");
  });

  it("badges environment-sourced values only", async () => {
    const sessiond = { url: "http://127.0.0.1:8810" };
    const panel = await mountListenerPanel(
      configResponse({ sessiond }, { sessiondUrl: true }, { sessiond }),
      tcp("0.0.0.0", 8810, "env", "env"),
    );

    expect(rowBadges(panel, "Running bind address")).toEqual(["environment override"]);
    expect(rowBadges(panel, "Running bind port")).toEqual(["environment override"]);
    expect(rowBadges(panel, "Web/API dial target")).toEqual(["environment override"]);
    expect(rowBadges(panel, "Desired bind address")).toEqual([]);
    expect(rowBadges(panel, "Desired bind port")).toEqual([]);
  });

  it("omits the environment badge for config-sourced values", async () => {
    const sessiond = { host: "0.0.0.0", port: 8810, url: "http://127.0.0.1:8810" };
    const panel = await mountListenerPanel(
      configResponse({ sessiond }, { sessiondUrl: false }, { sessiond }),
      tcp("0.0.0.0", 8810, "config", "config"),
    );

    expect(rowBadges(panel, "Running bind address")).toEqual([]);
    expect(rowBadges(panel, "Running bind port")).toEqual([]);
    expect(rowBadges(panel, "Web/API dial target")).toEqual([]);
  });

  it("renders and suppresses the dial-target coherence warning", async () => {
    const panel = await mountListenerPanel(configResponse({ sessiond: { port: 8810 } }));
    expect(listenerRoot(panel).textContent).toContain("Add sessiond.url or remove sessiond.port.");

    panel.configResponse = configResponse({ sessiond: { port: 8810 } }, { sessiondUrl: true });
    await panel.updateComplete;

    expect(listenerRoot(panel).textContent).not.toContain("Add sessiond.url or remove sessiond.port.");
  });

  it("suppresses the bind half once the daemon reports an environment port", async () => {
    const panel = await mountListenerPanel(configResponse({ sessiond: { url: "http://127.0.0.1:8810" } }));
    expect(listenerRoot(panel).textContent).toContain("Add sessiond.port or remove sessiond.url.");

    panel.sessiondListener = tcp("127.0.0.1", 8810, "config", "env");
    await panel.updateComplete;

    expect(listenerRoot(panel).textContent).not.toContain("Add sessiond.port or remove sessiond.url.");
  });
});
