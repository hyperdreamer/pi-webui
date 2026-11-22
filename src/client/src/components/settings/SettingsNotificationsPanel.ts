import { css, html, LitElement, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type {
  BrowserNotificationControllerSnapshot,
  BrowserNotificationTestResult,
} from "../../browserNotifications/controller";
import "./SettingsPanelFrame";
import type { SettingsNotice } from "./SettingsPanelFrame";

const SEPARATION_COPY = "Browser notifications are separate from the session notification inbox shown in chat.";
const SCOPE_COPY = "Applies to this browser profile and origin, across connected machines and projects.";
const CONDITIONS_COPY = "Alerts appear when a session becomes idle while you are looking elsewhere. A focused, visible window showing that session suppresses its alert.";
const DELIVERY_LIMIT_COPY = "Requires an open, connected PI WEBUI page. Closed, suspended, disconnected, or offline pages cannot receive live completions. Alerts are not reconstructed from page load or reconnect.";
const CONTENT_COPY = "Alerts contain the session name, project name, and “Session is idle”.";
const PERMISSION_DENIED_COPY = "This browser blocks notifications for PI WEBUI. Allow notifications in this site's browser permissions and check your operating system's notification settings, then enable browser notifications again.";
const STORAGE_UNAVAILABLE_COPY = "Browser notifications are unavailable because cross-window duplicate prevention could not access browser storage.";

@customElement("settings-notifications-panel")
export class SettingsNotificationsPanel extends LitElement {
  @property({ attribute: false }) state: BrowserNotificationControllerSnapshot | undefined;
  @property({ attribute: false }) onSetEnabled?: (enabled: boolean) => Promise<void>;
  @property({ attribute: false }) onTest?: () => Promise<BrowserNotificationTestResult>;
  @state() private testPending = false;
  @state() private testResult: { value: BrowserNotificationTestResult; controllerResult: BrowserNotificationControllerSnapshot["testResult"] | undefined } | undefined;

  override render(): TemplateResult {
    return html`
      <settings-panel-frame
        heading="Browser notifications"
        .description=${SCOPE_COPY}
        .notices=${this.availabilityNotices()}
      >
        <section class="notification-settings" aria-label="Browser notification settings">
          <p class="separation">${SEPARATION_COPY}</p>
          <label class="enable-control">
            <input
              type="checkbox"
              role="switch"
              aria-label="Enable browser notifications"
              .checked=${this.effectivePreferenceEnabled()}
              ?disabled=${this.enableDisabled()}
              @change=${(event: Event) => { this.handleEnabledChange(event); }}
            >
            <span>Enable browser notifications</span>
          </label>
          <dl class="permission-row">
            <div><dt>Browser permission</dt><dd>${permissionLabel(this.state?.availability.permission)}</dd></div>
          </dl>
          <div class="test-control">
            <button type="button" ?disabled=${this.testDisabled()} @click=${() => { void this.sendTest(); }}>Send test notification</button>
            ${this.state?.availability.preferenceStorage.state === "unavailable" ? html`
              <button type="button" ?disabled=${this.onSetEnabled === undefined} @click=${() => { void this.onSetEnabled?.(false); }}>Retry disabling notifications</button>
            ` : null}
          </div>
          <section class="information" aria-label="Browser notification conditions">
            <h3>When alerts appear</h3>
            <p>${CONDITIONS_COPY}</p>
            <h3>Delivery limit</h3>
            <p>${DELIVERY_LIMIT_COPY}</p>
            <h3>Alert content</h3>
            <p>${CONTENT_COPY}</p>
          </section>
        </section>
      </settings-panel-frame>
    `;
  }

  private effectivePreferenceEnabled(): boolean {
    const state = this.state;
    return state?.preference.enabled === true
      && state.availability.preferenceStorage.state === "available";
  }

  private enableDisabled(): boolean {
    const state = this.state;
    if (state === undefined) return true;
    const enabled = this.effectivePreferenceEnabled();
    if (state.enabling && !enabled) return true;
    return !enabled && !this.canEnable(state);
  }

  private canEnable(state: BrowserNotificationControllerSnapshot): boolean {
    const availability = state.availability;
    return availability.notificationApi === "supported"
      && availability.secureContext
      && availability.permission !== null
      && availability.permission !== "denied"
      && availability.preferenceStorage.state === "available";
  }

  private testDisabled(): boolean {
    const state = this.state;
    if (state === undefined || this.testPending || state.testing || state.enabling || !this.effectivePreferenceEnabled()) return true;
    const availability = state.availability;
    return availability.notificationApi !== "supported"
      || !availability.secureContext
      || availability.permission !== "granted"
      || availability.preferenceStorage.state !== "available"
      || availability.coordination.state !== "available"
      || this.onTest === undefined;
  }

  private handleEnabledChange(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    const enabled = input.checked;
    if (!enabled) {
      void this.onSetEnabled?.(false);
      return;
    }
    if (this.enableDisabled()) return;
    void this.onSetEnabled?.(true);
  }

  private async sendTest(): Promise<void> {
    if (this.testDisabled()) return;
    const onTest = this.onTest;
    if (onTest === undefined) return;
    this.testPending = true;
    this.testResult = undefined;
    const previousControllerResult = this.state?.testResult;
    try {
      const value = await onTest();
      const controllerResult = this.state?.testResult;
      if (controllerResult === previousControllerResult || controllerResult === "idle" || controllerResult === undefined) {
        this.testResult = { value, controllerResult };
      }
    } catch {
      this.testResult = { value: "failed", controllerResult: this.state?.testResult };
    } finally {
      this.testPending = false;
    }
  }

  private availabilityNotices(): readonly SettingsNotice[] {
    const state = this.state;
    const notices: SettingsNotice[] = [];
    if (state === undefined) {
      notices.push({ type: "availability", role: "status", content: "Checking browser notification availability…" });
      return notices;
    }

    const availability = state.availability;
    if (availability.notificationApi === "unsupported") {
      notices.push({ type: "availability", content: "Browser notifications are unavailable because this browser does not support the Notification API." });
    }
    if (!availability.secureContext) {
      notices.push({ type: "availability", content: "Browser notifications require a secure context. Use HTTPS outside localhost or loopback." });
    }
    if (availability.permission === "default") {
      notices.push({ type: "availability", role: "status", content: "Enable browser notifications to request permission." });
    } else if (availability.permission === "denied") {
      notices.push({ type: "availability", content: PERMISSION_DENIED_COPY });
    } else if (availability.permission === null && availability.notificationApi === "supported") {
      notices.push({ type: "availability", content: "Browser notification permission is unavailable in this context." });
    }
    if (availability.preferenceStorage.state === "unavailable") {
      notices.push({ type: "availability", content: "Browser notification preferences could not be saved or read. Browser notifications are off in this page." });
    }
    if (availability.coordination.state === "checking") {
      notices.push({ type: "availability", role: "status", content: "Checking cross-window duplicate prevention…" });
    } else if (availability.coordination.state === "unavailable") {
      notices.push({ type: "availability", content: coordinationFailureMessage(availability.coordination.reason) });
    }
    if (availability.viewerSuppression === "unavailable") {
      notices.push({ type: "warning", content: "Cross-window viewer suppression is unavailable in this browser. Duplicate prevention still applies." });
    }
    if (availability.operationError === "permission-request-failed") {
      notices.push({ type: "error", content: "The browser could not request notification permission." });
    } else if (availability.operationError === "notification-failed") {
      notices.push({ type: "error", content: "The browser could not create or display a notification." });
    } else if (availability.operationError === "navigation-failed") {
      notices.push({ type: "error", content: "Could not open the session for this browser notification." });
    }
    if (state.enabling) notices.push({ type: "availability", role: "status", content: "Waiting for browser permission…" });
    if (this.testPending || state.testing) {
      notices.push({ type: "availability", role: "status", content: "Creating test notification…" });
    } else {
      const result = this.testResult?.controllerResult === state.testResult
        ? this.testResult.value
        : state.testResult;
      if (result === "constructed") notices.push({ type: "success", role: "status", content: "Test notification created." });
      else if (result === "blocked") notices.push({ type: "info", role: "status", content: "Enable browser notifications and allow browser permission before testing." });
      else if (result === "failed") notices.push({ type: "error", content: "The browser could not create the test notification." });
    }
    return notices;
  }

  static override styles = css`
    :host { display: block; }
    .notification-settings { display: grid; gap: 16px; color: var(--pi-text); }
    p { margin: 0; line-height: 1.5; }
    .separation { font-weight: 600; }
    .enable-control { display: flex; align-items: center; gap: 10px; font-weight: 650; }
    input[role="switch"] { width: 18px; height: 18px; margin: 0; accent-color: var(--pi-accent); }
    .permission-row { margin: 0; }
    .permission-row > div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-top: 1px solid var(--pi-border); border-bottom: 1px solid var(--pi-border); }
    dt { font-weight: 600; }
    dd { margin: 0; color: var(--pi-muted); }
    .test-control { display: grid; justify-items: start; gap: 8px; }
    button { border: 1px solid var(--pi-border); border-radius: 8px; background: var(--pi-surface); color: var(--pi-text); padding: 8px 12px; font: inherit; cursor: pointer; }
    button:disabled { opacity: .55; cursor: not-allowed; }
    .information { display: grid; gap: 8px; padding-top: 4px; }
    h3 { margin: 8px 0 0; font-size: 14px; }
    .information p { color: var(--pi-muted); }
  `;
}

function permissionLabel(permission: NotificationPermission | null | undefined): string {
  if (permission === "default") return "Not requested";
  if (permission === "granted") return "Granted";
  if (permission === "denied") return "Blocked";
  return "Unavailable";
}

function coordinationFailureMessage(reason: "indexeddb-unavailable" | "open-failed" | "upgrade-blocked" | "write-failed" | "quota-exceeded"): string {
  if (reason === "quota-exceeded") {
    return "Browser notifications are unavailable because browser storage is full. Free site storage before trying again.";
  }
  return STORAGE_UNAVAILABLE_COPY;
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-notifications-panel": SettingsNotificationsPanel;
  }
}
