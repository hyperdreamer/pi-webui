// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserNotificationController, type BrowserNotificationAvailability, type BrowserNotificationControllerSnapshot, type BrowserNotificationHandle } from "../../browserNotifications/controller";
import { BrowserNotificationCandidates } from "../../browserNotifications/completionCandidates";
import { createBrowserNotificationPreferenceStore, type BrowserNotificationStorage } from "../../browserNotifications/preferences";
import type { BrowserNotificationClaimStore } from "../../browserNotifications/claimStore";
import { SettingsNotificationsPanel } from "./SettingsNotificationsPanel";

const SEPARATION = "Browser notifications are separate from the session notification inbox shown in chat.";
const SCOPE = "Applies to this browser profile and origin, across connected machines and projects.";
const CONDITIONS = "Alerts appear when a session becomes idle while you are looking elsewhere. A focused, visible window showing that session suppresses its alert.";
const DELIVERY = "Requires an open, connected PI WEBUI page. Closed, suspended, disconnected, or offline pages cannot receive live completions. Alerts are not reconstructed from page load or reconnect.";
const CONTENT = "Alerts contain the session name, project name, and “Session is idle”.";

const usableAvailability: BrowserNotificationAvailability = {
  notificationApi: "supported",
  secureContext: true,
  permission: "granted",
  preferenceStorage: { state: "available" },
  coordination: { state: "available" },
  viewerSuppression: "available",
  operationError: null,
};

function snapshot(overrides: Partial<BrowserNotificationControllerSnapshot> = {}): BrowserNotificationControllerSnapshot {
  return {
    preference: { version: 1, enabled: true },
    availability: usableAvailability,
    enabling: false,
    testing: false,
    testResult: "idle",
    ...overrides,
  };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("settings-notifications-panel", () => {
  it("panel_contains_exact_separation_and_delivery_copy", async () => {
    const panel = await mount(snapshot());
    const text = await renderedPanelText(panel);

    expect(text).toContain(SEPARATION);
    expect(text).toContain(SCOPE);
    expect(text).toContain(CONDITIONS);
    expect(text).toContain(DELIVERY);
    expect(text).toContain(CONTENT);
  });

  it("panel_renders_all_availability_states", async () => {
    const states: { availability: BrowserNotificationAvailability; message: string; enabled: boolean; testDisabled: boolean }[] = [
      { availability: usableAvailability, message: "", enabled: true, testDisabled: false },
      { availability: { ...usableAvailability, notificationApi: "unsupported", permission: null }, message: "Browser notifications are unavailable because this browser does not support the Notification API.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, secureContext: false }, message: "Browser notifications require a secure context. Use HTTPS outside localhost or loopback.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, permission: "default" }, message: "Enable browser notifications to request permission.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, permission: "denied" }, message: "This browser blocks notifications for PI WEBUI. Allow notifications in this site's browser permissions and check your operating system's notification settings, then enable browser notifications again.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, permission: null }, message: "Browser notification permission is unavailable in this context.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, preferenceStorage: { state: "unavailable", reason: "read-failed" } }, message: "Browser notification preferences could not be saved or read. Browser notifications are off in this page.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, preferenceStorage: { state: "unavailable", reason: "write-failed" } }, message: "Browser notification preferences could not be saved or read. Browser notifications are off in this page.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "checking" } }, message: "Checking cross-window duplicate prevention…", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "open-failed" } }, message: "Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "indexeddb-unavailable" } }, message: "Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "upgrade-blocked" } }, message: "Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "write-failed" } }, message: "Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "quota-exceeded" } }, message: "Browser notifications are unavailable because browser storage is full. Free site storage before trying again.", enabled: true, testDisabled: true },
      { availability: { ...usableAvailability, viewerSuppression: "unavailable" }, message: "Cross-window viewer suppression is unavailable in this browser. Duplicate prevention still applies.", enabled: true, testDisabled: false },
      { availability: { ...usableAvailability, operationError: "permission-request-failed", permission: "default" }, message: "The browser could not request notification permission.", enabled: false, testDisabled: true },
      { availability: { ...usableAvailability, operationError: "notification-failed" }, message: "The browser could not create or display a notification.", enabled: true, testDisabled: false },
    ];

    for (const current of states) {
      const panel = await mount(snapshot({
        preference: { version: 1, enabled: current.enabled },
        availability: current.availability,
      }), () => Promise.resolve("constructed"));
      const text = await renderedPanelText(panel);
      if (current.message !== "") expect(text).toContain(current.message);
      const root = panel.shadowRoot;
      if (root === null) throw new Error("Panel shadow root is unavailable");
      const toggle = root.querySelector<HTMLInputElement>("input[role='switch']");
      const test = root.querySelector<HTMLButtonElement>("button");
      expect(toggle?.checked).toBe(current.enabled);
      const expectedPermission = current.availability.permission === "default"
        ? "Not requested"
        : current.availability.permission === "granted"
          ? "Granted"
          : current.availability.permission === "denied"
            ? "Blocked"
            : "Unavailable";
      expect(root.querySelector("dd")?.textContent).toBe(expectedPermission);
      const enableDisabled = !current.enabled && (current.availability.notificationApi === "unsupported" || !current.availability.secureContext || current.availability.permission === null || current.availability.permission === "denied" || current.availability.preferenceStorage.state === "unavailable");
      expect(toggle?.disabled).toBe(enableDisabled);
      expect(test?.disabled).toBe(current.testDisabled);
      panel.remove();
    }

    const pendingPermission = await mount(snapshot({
      preference: { version: 1, enabled: false },
      availability: { ...usableAvailability, permission: "default" },
      enabling: true,
    }), () => Promise.resolve("blocked"));
    expect(await renderedPanelText(pendingPermission)).toContain("Waiting for browser permission…");
    const pendingToggle = pendingPermission.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    if (pendingToggle === null || pendingToggle === undefined) throw new Error("Pending permission switch is unavailable");
    expect(pendingToggle.disabled).toBe(true);
    expect(pendingPermission.shadowRoot?.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
    pendingPermission.remove();

    const unavailableBeforeSnapshot = new SettingsNotificationsPanel();
    document.body.append(unavailableBeforeSnapshot);
    await unavailableBeforeSnapshot.updateComplete;
    expect(await renderedPanelText(unavailableBeforeSnapshot)).toContain("Checking browser notification availability…");
    expect(unavailableBeforeSnapshot.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']")?.disabled).toBe(true);
    expect(unavailableBeforeSnapshot.shadowRoot?.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
    unavailableBeforeSnapshot.remove();

    const concurrentFailures = await mount(snapshot({
      preference: { version: 1, enabled: false },
      availability: {
        ...usableAvailability,
        permission: "denied",
        preferenceStorage: { state: "unavailable", reason: "write-failed" },
        coordination: { state: "unavailable", reason: "open-failed" },
      },
    }), () => Promise.resolve("blocked"));
    const concurrentText = await renderedPanelText(concurrentFailures);
    expect(concurrentText).toContain("This browser blocks notifications for PI WEBUI.");
    expect(concurrentText).toContain("Browser notification preferences could not be saved or read.");
    expect(concurrentText).toContain("Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.");
    concurrentFailures.remove();
  });

  it("panel_enable_action_keeps_user_activation_timing", async () => {
    const calls: boolean[] = [];
    const panel = new SettingsNotificationsPanel();
    panel.state = snapshot({
      preference: { version: 1, enabled: false },
      availability: { ...usableAvailability, permission: "default" },
    });
    panel.onSetEnabled = (enabled) => {
      calls.push(enabled);
      return Promise.resolve();
    };
    document.body.append(panel);
    await panel.updateComplete;
    const toggle = panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    if (toggle === null || toggle === undefined) throw new Error("Notification switch is unavailable");
    toggle.checked = true;
    let returned = false;
    toggle.addEventListener("change", () => { expect(calls).toEqual([true]); expect(returned).toBe(false); });
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    returned = true;
    expect(calls).toEqual([true]);
  });

  it("panel_test_action_reports_constructed_blocked_and_failed", async () => {
    const results: ("constructed" | "blocked" | "failed")[] = ["constructed", "blocked", "failed"];
    for (const result of results) {
      let completeTest: ((value: "constructed" | "blocked" | "failed") => void) | undefined;
      const testRequest = new Promise<"constructed" | "blocked" | "failed">((resolve) => { completeTest = resolve; });
      const onTest = vi.fn(() => testRequest);
      const panel = await mount(snapshot(), onTest);
      const button = panel.shadowRoot?.querySelector<HTMLButtonElement>("button");
      if (button === null || button === undefined) throw new Error("Test button is unavailable");
      button.click();
      await panel.updateComplete;
      expect(button.disabled).toBe(true);
      button.click();
      expect(onTest).toHaveBeenCalledOnce();
      if (completeTest === undefined) throw new Error("Test request resolver is unavailable");
      completeTest(result);
      await Promise.resolve();
      await panel.updateComplete;
      const text = await renderedPanelText(panel);
      if (result === "constructed") expect(text).toContain("Test notification created.");
      if (result === "blocked") expect(text).toContain("Enable browser notifications and allow browser permission before testing.");
      if (result === "failed") expect(text).toContain("The browser could not create the test notification.");
      expect(onTest).toHaveBeenCalledOnce();
      panel.remove();
    }

    const blockedPanelRef: { current?: SettingsNotificationsPanel } = {};
    const blockedDuringCheck = vi.fn(() => {
      const blockedPanel = blockedPanelRef.current;
      if (blockedPanel === undefined) throw new Error("Blocked test panel is unavailable");
      blockedPanel.state = snapshot({
        availability: { ...usableAvailability, coordination: { state: "unavailable", reason: "open-failed" } },
      });
      return Promise.resolve("blocked" as const);
    });
    const blockedPanel = await mount(snapshot(), blockedDuringCheck);
    blockedPanelRef.current = blockedPanel;
    blockedPanel.shadowRoot?.querySelector<HTMLButtonElement>("button")?.click();
    await Promise.resolve();
    const blockedText = await renderedPanelText(blockedPanel);
    expect(blockedText).toContain("Enable browser notifications and allow browser permission before testing.");
    expect(blockedText).toContain("Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.");
    blockedPanel.remove();

    const disabledTest = vi.fn(() => Promise.resolve("constructed" as const));
    const panel = await mount(snapshot({ preference: { version: 1, enabled: false }}), disabledTest);
    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>("button");
    if (button === null || button === undefined) throw new Error("Disabled test button is unavailable");
    expect(button.disabled).toBe(true);
    button.click();
    expect(disabledTest).not.toHaveBeenCalled();
  });

  it("retries_a_failed_disable_through_the_panel_after_storage_recovers", async () => {
    let stored = '{"version":1,"enabled":true}';
    let failWrite = true;
    const write = vi.fn((_key: string, value: string) => {
      if (failWrite) throw new Error("storage unavailable");
      stored = value;
    });
    const fixture = await mountControllerPanel({ getItem: () => stored, setItem: write });
    const toggle = fixture.panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    if (toggle === null || toggle === undefined) throw new Error("Notification switch is unavailable");
    expect(toggle.checked).toBe(true);
    toggle.click();
    await fixture.panel.updateComplete;
    expect(write).toHaveBeenCalledTimes(1);
    expect(stored).toBe('{"version":1,"enabled":true}');
    expect(fixture.controller.snapshot.preference.enabled).toBe(false);
    expect(fixture.controller.snapshot.availability.preferenceStorage).toEqual({ state: "unavailable", reason: "write-failed" });

    failWrite = false;
    await fixture.controller.refreshAvailability();
    await fixture.panel.updateComplete;
    expect(fixture.controller.snapshot.preference.enabled).toBe(false);
    const panelRoot = fixture.panel.shadowRoot;
    if (panelRoot === null) throw new Error("Notification panel shadow root is unavailable");
    const retry = [...panelRoot.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent.includes("Retry disabling notifications"));
    expect(retry).toBeDefined();
    retry?.click();
    await fixture.panel.updateComplete;
    expect(write).toHaveBeenCalledTimes(2);
    expect(stored).toBe('{"version":1,"enabled":false}');
    expect(fixture.controller.snapshot.preference.enabled).toBe(false);
    expect(fixture.controller.snapshot.availability.preferenceStorage).toEqual({ state: "available" });
    expect(toggle.disabled).toBe(false);
    fixture.controller.dispose();
  });

  it("shows_late_test_notification_errors_instead_of_success", async () => {
    const fixture = await mountControllerPanel({
      getItem: () => '{"version":1,"enabled":true}',
      setItem: () => undefined,
    });
    const button = fixture.panel.shadowRoot?.querySelector<HTMLButtonElement>("button");
    if (button === null || button === undefined) throw new Error("Test button is unavailable");
    button.click();
    await vi.waitFor(async () => { expect(await renderedPanelText(fixture.panel)).toContain("Test notification created."); });
    fixture.handle.onerror?.(new Event("error"));
    const text = await renderedPanelText(fixture.panel);
    expect(text).toContain("The browser could not create the test notification.");
    expect(text).not.toContain("Test notification created.");
    fixture.controller.dispose();
  });

  it("reports_a_rejected_test_callback_until_the_controller_reports_a_new_result", async () => {
    const panel = await mount(snapshot({ testResult: "constructed" }), () => Promise.reject(new Error("test action failed")));
    panel.shadowRoot?.querySelector<HTMLButtonElement>("button")?.click();
    await Promise.resolve();
    let text = await renderedPanelText(panel);
    expect(text).toContain("The browser could not create the test notification.");
    expect(text).not.toContain("Test notification created.");
    panel.state = snapshot({ testResult: "blocked" });
    text = await renderedPanelText(panel);
    expect(text).toContain("Enable browser notifications and allow browser permission before testing.");
    expect(text).not.toContain("The browser could not create the test notification.");
  });

  it("panel_disable_is_available_for_previously_enabled_unavailable_state", async () => {
    const onSetEnabled = vi.fn(() => Promise.resolve());
    const panel = await mount(snapshot({
      preference: { version: 1, enabled: true },
      availability: { ...usableAvailability, notificationApi: "unsupported", permission: null, coordination: { state: "unavailable", reason: "open-failed" } },
    }));
    panel.onSetEnabled = onSetEnabled;
    await panel.updateComplete;
    const toggle = panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    if (toggle === null || toggle === undefined) throw new Error("Notification switch is unavailable");
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSetEnabled).toHaveBeenCalledWith(false);
  });
});

async function mountControllerPanel(storage: BrowserNotificationStorage): Promise<{
  panel: SettingsNotificationsPanel;
  controller: BrowserNotificationController;
  handle: BrowserNotificationHandle;
}> {
  const panel = new SettingsNotificationsPanel();
  const handle: BrowserNotificationHandle = { onclick: null, onclose: null, onerror: null, close: () => undefined };
  const claims: BrowserNotificationClaimStore = {
    coordination: { state: "available" },
    open: () => Promise.resolve({ state: "available" }),
    prune: () => Promise.resolve({ ok: true, removed: 0 }),
    tryClaim: () => { throw new Error("Unexpected claim"); },
    markBlocked: () => { throw new Error("Unexpected blocked claim"); },
    close: () => undefined,
  };
  const controller = new BrowserNotificationController({
    preferences: createBrowserNotificationPreferenceStore(storage),
    candidates: new BrowserNotificationCandidates(),
    claims,
    createViewerChannel: () => ({
      availability: "available",
      query: () => Promise.resolve("not-viewing"),
      setClosing: () => undefined,
      publishPreferenceChanged: () => undefined,
      close: () => undefined,
    }),
    notification: {
      permission: () => "granted",
      requestPermission: () => Promise.resolve("granted"),
      create: () => handle,
    },
    isSecureContext: () => true,
    document,
    pageEvents: window,
    clock: { now: () => Date.now(), setTimeout: (callback, delay) => window.setTimeout(callback, delay), clearTimeout: (id) => { window.clearTimeout(id); } },
    isActiveChat: () => false,
    resolveNames: () => ({ sessionName: undefined, projectName: undefined }),
    focusWindow: () => undefined,
    navigate: () => Promise.resolve(),
    onChange: (state) => { panel.state = state; },
  });
  panel.onSetEnabled = (enabled) => controller.setEnabled(enabled);
  panel.onTest = () => controller.sendTestNotification();
  document.body.append(panel);
  controller.connect();
  await controller.refreshAvailability();
  await panel.updateComplete;
  return { panel, controller, handle };
}

async function renderedPanelText(panel: SettingsNotificationsPanel): Promise<string> {
  await panel.updateComplete;
  const frame = panel.shadowRoot?.querySelector("settings-panel-frame");
  if (frame !== null && frame !== undefined) await frame.updateComplete;
  return `${panel.shadowRoot?.textContent ?? ""} ${frame?.shadowRoot?.textContent ?? ""}`;
}

async function mount(state: BrowserNotificationControllerSnapshot, onTest?: () => Promise<"constructed" | "blocked" | "failed">): Promise<SettingsNotificationsPanel> {
  const panel = new SettingsNotificationsPanel();
  panel.state = state;
  if (onTest !== undefined) panel.onTest = onTest;
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}
