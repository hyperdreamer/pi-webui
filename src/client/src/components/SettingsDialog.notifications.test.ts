// @vitest-environment jsdom
import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserNotificationControllerSnapshot } from "../browserNotifications/controller";
import { activeSettingsPanelTag, SettingsDialog } from "./SettingsDialog";
import type { SettingsNotificationsPanel } from "./settings/SettingsNotificationsPanel";

const snapshot: BrowserNotificationControllerSnapshot = {
  preference: { version: 1, enabled: true },
  availability: {
    notificationApi: "supported",
    secureContext: true,
    permission: "granted",
    preferenceStorage: { state: "available" },
    coordination: { state: "available" },
    viewerSuppression: "available",
    operationError: null,
  },
  enabling: false,
  testing: false,
  testResult: "idle",
};

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("settings dialog browser notifications", () => {
  it("notifications_is_a_standalone_settings_panel", async () => {
    expect(activeSettingsPanelTag("notifications")).toBe("settings-notifications-panel");

    const dialog = new SettingsDialog();
    dialog.section = "notifications";
    const host = document.createElement("div");
    document.body.append(host);
    render(dialog.render(), host);
    await Promise.resolve();

    const nav = host.querySelector<HTMLElement>("nav[aria-label='Settings sections']");
    const buttons = [...(nav?.querySelectorAll("button") ?? [])];
    expect(buttons[0]?.textContent).toContain("General");
    expect(buttons[1]?.textContent).toContain("Notifications");
    expect(buttons[1]?.textContent).toContain("This browser");
    expect(host.querySelectorAll("settings-notifications-panel")).toHaveLength(1);
    expect(host.querySelectorAll("settings-general-panel, settings-sessiond-panel, settings-packages-panel, settings-plugins-panel, settings-shortcuts-panel, settings-model-tiers-panel, settings-utility-models-panel")).toHaveLength(0);
  });

  it("notifications_panel_forwards_app_state_and_actions", async () => {
    const setEnabled = vi.fn(() => Promise.resolve());
    const testNotification = vi.fn(() => Promise.resolve("constructed" as const));
    const requestPermission = vi.fn(() => Promise.resolve("granted" as const));
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    const dialog = new SettingsDialog();
    dialog.section = "notifications";
    dialog.browserNotificationState = snapshot;
    dialog.onSetBrowserNotificationsEnabled = setEnabled;
    dialog.onTestBrowserNotification = testNotification;
    const host = document.createElement("div");
    document.body.append(host);
    render(dialog.render(), host);
    const panel = host.querySelector<SettingsNotificationsPanel>("settings-notifications-panel");
    if (panel === null) throw new Error("Notifications panel was not mounted");
    await panel.updateComplete;

    expect(panel.state).toBe(snapshot);
    expect(setEnabled).not.toHaveBeenCalled();
    expect(testNotification).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();

    const toggle = panel.shadowRoot?.querySelector<HTMLInputElement>("input[role='switch']");
    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>("button");
    if (toggle === null || toggle === undefined || button === null || button === undefined) {
      throw new Error("Notifications panel controls were not rendered");
    }
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    button.click();
    await Promise.resolve();

    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(testNotification).toHaveBeenCalledOnce();
  });
});
